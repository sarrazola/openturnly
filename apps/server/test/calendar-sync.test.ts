import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { addDays, todayIn, weekdayOf } from "@openturnly/core";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { appointments, automationDeliveries } from "../src/db/schema.ts";
import { createCalendarSync } from "../src/lib/calendar-sync.ts";
import {
  createBusiness,
  createTestApp,
  setUpOwner,
  type TestApp,
  type TestClient,
} from "./helpers.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
const PRIMARY_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";

type FakeEvent = {
  id: string;
  calendarId: string;
  summary: string;
  description: string;
  location: string;
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  attendees?: { email?: string; self?: boolean; responseStatus?: string }[];
  hangoutLink?: string;
  status?: string;
  transparency?: string;
  eventType?: string;
  extendedProperties?: { private?: Record<string, string> };
};

/** Stands in for Google: tokens, calendars and events, with switches to make it fail. */
async function fakeGoogle() {
  const calendars = new Map<string, { summary: string; timeZone: string }>();
  const events = new Map<string, FakeEvent>();
  /** Ids of deleted events: Google never takes them again. */
  const deleted = new Set<string>();
  const log: { method: string; path: string; sendUpdates: string | null }[] = [];
  const state = {
    accounts: { "code-owner": "owner@gmail.com", "code-juan": "juan@gmail.com" } as Record<
      string,
      string
    >,
    grantCalendar: true,
    scope: CALENDAR_SCOPE,
    failMoves: false,
    failReads: false,
    expiresIn: 3600,
    revoked: false,
    failEvents: false,
    /** Takes the next new event, but its answer gets lost. */
    loseAnswer: false,
    /** New events wait for this. */
    hold: null as Promise<void> | null,
    revokedTokens: [] as string[],
  };
  let counter = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      const url = new URL(req.url ?? "", "http://google.test");
      const path = url.pathname;
      const reply = (status: number, value?: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(value === undefined ? "" : JSON.stringify(value));
      };
      log.push({
        method: req.method ?? "",
        path,
        sendUpdates: url.searchParams.get("sendUpdates"),
      });

      if (path === "/token") {
        const form = new URLSearchParams(body);
        if (form.get("grant_type") === "refresh_token") {
          if (state.revoked) return reply(400, { error: "invalid_grant" });
          return reply(200, { access_token: `at-${++counter}`, expires_in: state.expiresIn });
        }
        const email = state.accounts[form.get("code") ?? ""];
        if (!email) return reply(400, { error: "invalid_grant" });
        const idToken = [
          "e30",
          Buffer.from(JSON.stringify({ sub: `sub-${email}`, email })).toString("base64url"),
          "sig",
        ].join(".");
        return reply(200, {
          access_token: `at-${++counter}`,
          refresh_token: `rt-${email}`,
          expires_in: state.expiresIn,
          scope: ["openid", "https://www.googleapis.com/auth/userinfo.email"]
            .concat(state.grantCalendar ? [state.scope] : [])
            .join(" "),
          id_token: idToken,
        });
      }
      if (path === "/revoke") {
        state.revokedTokens.push(new URLSearchParams(body).get("token") ?? "");
        return reply(200, {});
      }
      if (!req.headers.authorization?.startsWith("Bearer at-")) return reply(401, {});

      const json = body ? JSON.parse(body) : {};
      if (path === "/calendar/v3/calendars" && req.method === "POST") {
        const id = `cal-${++counter}@group.calendar.google.com`;
        calendars.set(id, json);
        return reply(200, { id, ...json });
      }
      const calendarMatch = /^\/calendar\/v3\/calendars\/([^/]+)$/.exec(path);
      if (calendarMatch) {
        const id = decodeURIComponent(calendarMatch[1] ?? "");
        if (!calendars.has(id)) return reply(404, { error: { errors: [{ reason: "notFound" }] } });
        if (req.method === "DELETE") {
          calendars.delete(id);
          for (const [key, event] of events) if (event.calendarId === id) events.delete(key);
          return reply(204);
        }
        calendars.set(id, { ...calendars.get(id), ...json });
        return reply(200, { id, ...calendars.get(id) });
      }
      const moveMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)\/move$/.exec(path);
      if (moveMatch) {
        const event = events.get(decodeURIComponent(moveMatch[2] ?? ""));
        if (!event) return reply(404, {});
        if (state.failMoves) return reply(403, { error: { message: "cannot move" } });
        event.calendarId = url.searchParams.get("destination") ?? "";
        return reply(200, event);
      }
      const eventsMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
      if (eventsMatch) {
        const calendarId = decodeURIComponent(eventsMatch[1] ?? "");
        if (calendarId !== "primary" && !calendars.has(calendarId)) {
          return reply(404, { error: { errors: [{ reason: "notFound" }] } });
        }
        if (state.failEvents) return reply(503, { error: { message: "backend error" } });
        const meeting =
          url.searchParams.get("conferenceDataVersion") === "1" &&
          json.conferenceData?.createRequest;
        const eventId = eventsMatch[2] ? decodeURIComponent(eventsMatch[2]) : null;
        if (!eventId && req.method === "GET") {
          if (state.failReads) return reply(503, { error: { message: "backend error" } });
          const tags = url.searchParams.getAll("privateExtendedProperty");
          return reply(200, {
            items: [...events.values()].filter(
              (event) =>
                event.calendarId === calendarId &&
                tags.every((tag) => {
                  const [key = "", value] = tag.split("=");
                  return event.extendedProperties?.private?.[key] === value;
                }),
            ),
          });
        }
        if (!eventId && req.method === "POST") {
          if (state.hold) await state.hold;
          const id = json.id ?? `evt-${++counter}`;
          if (events.has(id) || deleted.has(id)) {
            return reply(409, { error: { errors: [{ reason: "duplicate" }] } });
          }
          const event: FakeEvent = {
            ...json,
            id,
            calendarId,
            ...(meeting ? { hangoutLink: `https://meet.google.com/abc-${id}` } : {}),
          };
          delete (event as Record<string, unknown>).conferenceData;
          events.set(id, event);
          if (state.loseAnswer) {
            state.loseAnswer = false;
            return reply(503, { error: { message: "backend error" } });
          }
          return reply(200, event);
        }
        const event = eventId ? events.get(eventId) : undefined;
        if (eventId && deleted.has(eventId) && req.method === "GET") {
          return reply(200, { id: eventId, status: "cancelled" });
        }
        if (!event) return reply(404, { error: { errors: [{ reason: "notFound" }] } });
        if (req.method === "GET") return reply(200, event);
        if (req.method === "DELETE") {
          events.delete(event.id);
          deleted.add(event.id);
          return reply(204);
        }
        const { conferenceData: _ignored, ...fields } = json;
        Object.assign(event, fields);
        if (meeting && !event.hangoutLink)
          event.hangoutLink = `https://meet.google.com/abc-${event.id}`;
        return reply(200, event);
      }
      return reply(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, calendars, events, deleted, log, state };
}

function nextSaturday(): string {
  let date = addDays(todayIn("America/Bogota"), 2);
  while (weekdayOf(date) !== 6) date = addDays(date, 1);
  return date;
}

/** Goes through Google's consent as `client`, with Google answering `code`. */
async function connect(client: TestClient, code: string, returnTo = "/admin/account") {
  const start = await client.raw("GET", `/api/integrations/google/start?returnTo=${returnTo}`);
  expect(start.status).toBe(302);
  const consent = new URL(start.headers.get("location") ?? "");
  expect(consent.origin).toBe("https://accounts.google.com");
  expect(consent.searchParams.get("scope")).toMatch(
    new RegExp(`^openid email (${CALENDAR_SCOPE}|${PRIMARY_SCOPE})$`),
  );
  expect(consent.searchParams.get("redirect_uri")).toBe(
    "http://localhost:3000/api/integrations/google/callback",
  );
  const state = consent.searchParams.get("state") ?? "";
  const back = await client.raw(
    "GET",
    `/api/integrations/google/callback?code=${code}&state=${encodeURIComponent(state)}`,
  );
  expect(back.status).toBe(302);
  return { location: back.headers.get("location") ?? "", state };
}

async function shop(access: "separate" | "primary" = "separate") {
  const google = await fakeGoogle();
  const settings = {
    clientId: "client-id.apps.googleusercontent.com",
    clientSecret: "client-secret",
    redirectUrl: "http://localhost:3000/api/integrations/google/callback",
    calendarAccess: access,
  };
  /** What the install asks for from now on. */
  const askFor = (next: "separate" | "primary") => {
    settings.calendarAccess = next;
    google.state.scope = next === "primary" ? PRIMARY_SCOPE : CALENDAR_SCOPE;
  };
  askFor(access);
  const app = await createTestApp({
    google: settings,
    googleUrl: google.url,
  });
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner);
  const base = `/api/businesses/${business.id}`;
  const service = (
    await owner.post(`${base}/services`, { name: "Corte", durationMin: 60, priceAmount: 20_000 })
  ).body.service;
  const date = nextSaturday();
  const customer = app.client();
  const book = (serviceId: string, time = "10:00", resourceId: string | null = null) =>
    customer.post("/api/public/businesses/fte-barber/bookings", {
      serviceId,
      resourceId,
      date,
      time,
      customer: {
        firstName: "Ana",
        lastName: "Pérez",
        phone: "+57 300 123 4567",
        email: "ana@example.com",
      },
    });
  return { app, google, askFor, owner, business, base, service, date, book };
}

async function signIn(app: TestApp, email: string, password: string) {
  const client = app.client();
  const res = await client.post("/api/auth/sign-in/email", { email, password });
  expect(res.status).toBe(200);
  return client;
}

describe("connecting a calendar", () => {
  it("is off without the install's Google client", async () => {
    const app = await createTestApp();
    const owner = await setUpOwner(app);
    expect((await owner.get("/api/me/calendar")).body).toMatchObject({
      available: false,
      connection: null,
    });
    expect((await owner.raw("GET", "/api/integrations/google/start")).status).toBe(404);
  });

  it("connects, makes a calendar named after the business and copies appointments", async () => {
    const { owner, google, service, book } = await shop();
    const first = await book(service.id, "09:00");
    expect(first.status).toBe(201);

    const { location } = await connect(owner, "code-owner");
    expect(location).toBe("/admin/account?calendar=connected");
    const view = (await owner.get("/api/me/calendar")).body;
    expect(view.connection).toMatchObject({ email: "owner@gmail.com", status: "connected" });
    expect(view.businesses).toEqual([
      expect.objectContaining({ name: "FTE Barber Studio", role: "owner", enabled: true }),
    ]);

    // The appointment booked before connecting is already there.
    expect([...google.calendars.values()]).toEqual([
      { summary: "FTE Barber Studio", timeZone: "America/Bogota" },
    ]);
    expect([...google.events.values()]).toEqual([
      expect.objectContaining({
        summary: "Ana Pérez · Corte",
        description: expect.stringContaining(`Código de reserva: ${first.body.appointment.code}`),
      }),
    ]);

    // New ones arrive while the booking is made, never with the customer as a guest.
    await book(service.id, "11:00");
    expect(google.events.size).toBe(2);
    expect([...google.events.values()].every((event) => !event.attendees)).toBe(true);
    expect(JSON.stringify([...google.events.values()])).not.toContain("conferenceData");
    // The tokens never leave the server.
    expect(JSON.stringify(view)).not.toContain("rt-owner");
  });

  it("refuses a consent that isn't theirs, or without the calendar", async () => {
    const { app, owner, google } = await shop();
    const start = await owner.raw("GET", "/api/integrations/google/start");
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";

    const tampered = await owner.raw(
      "GET",
      `/api/integrations/google/callback?code=code-owner&state=${state}x`,
    );
    expect(tampered.headers.get("location")).toBe("/admin/account?calendar=expired");

    const stranger = app.client();
    const other = await stranger.raw(
      "GET",
      `/api/integrations/google/callback?code=code-owner&state=${encodeURIComponent(state)}`,
    );
    expect(other.headers.get("location")).toBe("/admin/account?calendar=signed_out");

    const denied = await owner.raw(
      "GET",
      `/api/integrations/google/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    );
    expect(denied.headers.get("location")).toBe("/admin/account?calendar=denied");

    google.state.grantCalendar = false;
    const { location } = await connect(owner, "code-owner");
    expect(location).toBe("/admin/account?calendar=calendar_not_allowed");
    expect(google.state.revokedTokens).toEqual(["rt-owner@gmail.com"]);
    expect((await owner.get("/api/me/calendar")).body.connection).toBeNull();

    // Only paths of this install to come back to.
    google.state.grantCalendar = true;
    expect((await connect(owner, "code-owner", "//evil.example")).location).toBe(
      "/admin/account?calendar=connected",
    );
  });
});

describe("connecting from the phone app", () => {
  const begin = async (client: Awaited<ReturnType<typeof shop>>["owner"]) => {
    const { body } = await client.post("/api/me/calendar/connect", { scheme: "openturnly" });
    const state = new URL(body.url).searchParams.get("state") ?? "";
    return { url: body.url as string, state };
  };
  const answer = (query: Record<string, string>) =>
    `/api/integrations/google/callback?${new URLSearchParams(query)}`;

  it("hands Google's answer to the app, which finishes with its own session", async () => {
    const { app, owner } = await shop();
    const { url, state } = await begin(owner);
    expect(new URL(url).origin).toBe("https://accounts.google.com");

    // The phone's browser has no session, and nothing is connected by getting here.
    const browser = app.client();
    const back = await browser.raw("GET", answer({ code: "code-owner", state }));
    const location = back.headers.get("location") ?? "";
    expect(location.startsWith("openturnly://calendar?")).toBe(true);
    const sent = new URL(location).searchParams;
    expect([sent.get("code"), sent.get("state")]).toEqual(["code-owner", state]);
    expect((await owner.get("/api/me/calendar")).body.connection).toBeNull();

    const finished = await owner.post("/api/me/calendar/connect/finish", {
      code: "code-owner",
      state,
    });
    expect(finished.status).toBe(200);
    expect(finished.body.connection).toMatchObject({
      email: "owner@gmail.com",
      status: "connected",
    });
  });

  it("is finished only by whoever started it, there", async () => {
    const { app, owner, google, base } = await shop();
    const { state } = await begin(owner);
    const finish = (client: typeof owner, value: string) =>
      client.post("/api/me/calendar/connect/finish", { code: "code-owner", state: value });

    expect((await finish(app.client(), state)).status).toBe(401);
    await owner.post(`${base}/members`, {
      name: "Ana",
      email: "ana@example.com",
      password: "ana-password-1",
      role: "admin",
    });
    const ana = app.client();
    await ana.post("/api/auth/sign-in/email", {
      email: "ana@example.com",
      password: "ana-password-1",
    });
    expect((await finish(ana, state)).body.error.code).toBe("calendar_connect_expired");
    expect((await finish(owner, `${state}x`)).body.error.code).toBe("calendar_connect_expired");
    // One started on the web ends on the web.
    const web = await owner.raw("GET", "/api/integrations/google/start");
    const webState = new URL(web.headers.get("location") ?? "").searchParams.get("state") ?? "";
    expect((await finish(owner, webState)).body.error.code).toBe("calendar_connect_expired");

    const denied = await owner.raw("GET", answer({ error: "access_denied", state }));
    expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe("denied");

    google.state.grantCalendar = false;
    expect((await finish(owner, state)).body.error.code).toBe("calendar_not_allowed");
    expect((await owner.get("/api/me/calendar")).body.connection).toBeNull();

    for (const scheme of ["https", "javascript", "Open Turnly", ""]) {
      expect((await owner.post("/api/me/calendar/connect", { scheme })).status).toBe(400);
    }
  });
});

describe("keeping the copies up to date", () => {
  it("moves and removes the copy with the appointment, and follows a rename", async () => {
    const { owner, google, base, business, service, date, book } = await shop();
    await connect(owner, "code-owner");
    const booked = (await book(service.id, "09:00")).body.appointment;
    const [event] = [...google.events.values()];

    const moved = await owner.patch(`${base}/appointments/${booked.id}`, {
      serviceId: service.id,
      resourceId: null,
      date,
      time: "11:00",
    });
    expect(moved.status).toBe(200);
    expect(google.events.get(event?.id ?? "")?.start.dateTime).toBe(
      moved.body.appointment.startsAt,
    );

    await owner.patch(`/api/businesses/${business.id}`, { name: "FTE Barbería" });
    expect([...google.calendars.values()][0]?.summary).toBe("FTE Barbería");

    expect((await owner.post(`${base}/appointments/${booked.id}/cancel`)).status).toBe(200);
    expect(google.events.size).toBe(0);
  });

  it("tries again later when Google fails, without failing the booking", async () => {
    const { app, owner, google, service, book } = await shop();
    await connect(owner, "code-owner");
    google.state.failEvents = true;
    expect((await book(service.id)).status).toBe(201);
    expect(google.events.size).toBe(0);

    google.state.failEvents = false;
    // Not due yet: nothing happens.
    await app.app.automations.sweep(Date.now());
    expect(google.events.size).toBe(0);
    await app.app.automations.sweep(Date.now() + 2 * 60_000);
    expect(google.events.size).toBe(1);
  });

  it("never writes one twice: the answer was lost, or two are at it", async () => {
    const { app, owner, google, service, book } = await shop();
    await connect(owner, "code-owner");
    // Google keeps the event, but the booking never hears so.
    google.state.loseAnswer = true;
    const first = await book(service.id, "09:00");
    expect(first.status).toBe(201);
    expect(google.events.size).toBe(1);
    await app.app.automations.sweep(Date.now() + 2 * 60_000);
    expect(google.events.size).toBe(1);

    // The sweep, and another server with its own memory, while a booking is being written.
    let release = () => {};
    google.state.hold = new Promise((resolve) => {
      release = resolve;
    });
    const booking = book(service.id, "11:00");
    const inserts = () =>
      google.log.filter((entry) => entry.method === "POST" && entry.path.endsWith("/events"));
    const before = inserts().length;
    await expect.poll(() => inserts().length).toBe(before + 1);
    const elsewhere = createCalendarSync({ db: app.db, config: app.config });
    const others = [app.app.automations.sweep(Date.now()), elsewhere.sweep(Date.now())];
    await expect.poll(() => inserts().length).toBe(before + 2);
    release();
    await Promise.all([booking, ...others]);
    google.state.hold = null;
    expect((await booking).status).toBe(201);
    expect(google.events.size).toBe(2);

    // Settled: whatever was left to put right is, and then there's nothing else to write.
    await app.app.automations.sweep(Date.now() + 1000);
    const written = google.log.length;
    await app.app.automations.sweep(Date.now() + 2000);
    expect(google.log.length).toBe(written);
    expect(google.events.size).toBe(2);
  });

  it("writes one again after it was deleted in Google", async () => {
    const { owner, google, base, service, date, book } = await shop();
    await connect(owner, "code-owner");
    const booked = (await book(service.id, "09:00")).body.appointment;
    const [event] = [...google.events.keys()];
    google.events.delete(event ?? "");
    google.deleted.add(event ?? "");
    await owner.patch(`${base}/appointments/${booked.id}`, {
      serviceId: service.id,
      resourceId: null,
      date,
      time: "11:00",
    });
    expect(google.events.size).toBe(1);
    expect([...google.events.keys()]).not.toContain(event);
  });

  it("notices when the person took the access back", async () => {
    const { owner, google, service, book } = await shop();
    google.state.expiresIn = 0;
    await connect(owner, "code-owner");
    google.state.revoked = true;
    expect((await book(service.id)).status).toBe(201);
    expect((await owner.get("/api/me/calendar")).body.connection.status).toBe("disconnected");

    // Connecting again catches up.
    google.state.revoked = false;
    await connect(owner, "code-owner");
    expect((await owner.get("/api/me/calendar")).body.connection.status).toBe("connected");
    expect(google.events.size).toBe(1);
  });

  it("disconnects: deletes the calendars and revokes the access", async () => {
    const { owner, google, service, book } = await shop();
    await connect(owner, "code-owner");
    await book(service.id);
    const after = await owner.delete("/api/me/calendar");
    expect(after.status).toBe(200);
    expect(after.body.connection).toBeNull();
    expect(google.calendars.size).toBe(0);
    expect(google.state.revokedTokens).toEqual(["rt-owner@gmail.com"]);
  });
});

describe("online services", () => {
  it("the professional's calendar makes the call and invites the customer", async () => {
    const { app, owner, google, base, book } = await shop();
    const online = (
      await owner.post(`${base}/services`, {
        name: "Asesoría",
        durationMin: 60,
        priceAmount: 50_000,
        mode: "online",
      })
    ).body.service;
    expect(online.mode).toBe("online");
    const juan = (
      await owner.post(`${base}/professionals`, { name: "Juan", serviceIds: [online.id] })
    ).body.professional;
    await owner.post(`${base}/professionals`, { name: "Pepe", serviceIds: [online.id] });
    await owner.post(`${base}/members`, {
      name: "Juan",
      email: "juan@example.com",
      password: "juan-password-1",
      role: "professional",
      resourceId: juan.id,
    });

    // Nobody can host the call yet: the booking page doesn't offer it.
    const before = (await app.client().get("/api/public/businesses/fte-barber")).body;
    expect(before.services.map((service: { name: string }) => service.name)).not.toContain(
      "Asesoría",
    );

    const juanClient = await signIn(app, "juan@example.com", "juan-password-1");
    await connect(juanClient, "code-juan");
    await connect(owner, "code-owner");

    const page = (await app.client().get("/api/public/businesses/fte-barber")).body;
    expect(page.services).toContainEqual(
      expect.objectContaining({ name: "Asesoría", mode: "online" }),
    );
    // Only Juan, whose calendar is connected, takes it.
    expect(
      page.professionals
        .filter((member: { serviceIds: string[] }) => member.serviceIds.includes(online.id))
        .map((member: { name: string }) => member.name),
    ).toEqual(["Juan"]);

    const booked = await book(online.id, "10:00");
    expect(booked.status).toBe(201);
    const link = booked.body.appointment.meetingUrl;
    expect(link).toMatch(/^https:\/\/meet\.google\.com\//);

    const copies = [...google.events.values()];
    expect(copies).toHaveLength(2);
    const hosted = copies.find((event) => event.hangoutLink);
    expect(hosted?.attendees).toEqual([expect.objectContaining({ email: "ana@example.com" })]);
    // The customer sees the copy they're invited to: no admin link in it.
    expect(hosted?.description).not.toContain("/admin/");
    const ownerCopy = copies.find((event) => !event.hangoutLink);
    expect(ownerCopy?.summary).toBe("Ana Pérez · Asesoría (Juan)");
    expect(ownerCopy?.description).toContain(`Videollamada: ${link}`);
    expect(
      google.log.find(
        (entry) =>
          entry.method === "POST" && entry.path.endsWith("/events") && entry.sendUpdates === "all",
      ),
    ).toBeDefined();

    // Cancelling tells the customer through Google too.
    await owner.post(`${base}/appointments/${booked.body.appointment.id}/cancel`);
    expect(google.events.size).toBe(0);
    expect(
      google.log.filter((entry) => entry.method === "DELETE" && entry.sendUpdates === "all"),
    ).toHaveLength(1);
  });
});

describe("online services without a host", () => {
  it("the team can still book it: no call, and no copy promises one", async () => {
    const { owner, google, base, date } = await shop();
    const online = (
      await owner.post(`${base}/services`, {
        name: "Asesoría",
        durationMin: 60,
        priceAmount: 50_000,
        mode: "online",
      })
    ).body.service;
    const pepe = (
      await owner.post(`${base}/professionals`, { name: "Pepe", serviceIds: [online.id] })
    ).body.professional;
    await connect(owner, "code-owner");

    const booked = await owner.post(`${base}/appointments`, {
      serviceId: online.id,
      resourceId: pepe.id,
      date,
      time: "10:00",
      customer: { firstName: "Ana", lastName: "Pérez", phone: "+57 300 123 4567" },
    });
    expect(booked.status).toBe(201);
    expect(booked.body.appointment.meetingUrl).toBeNull();
    const [copy] = [...google.events.values()];
    expect(copy?.hangoutLink).toBeUndefined();
    expect(copy?.attendees).toBeUndefined();
    expect(copy?.description).not.toContain("Videollamada");
  });
});

/** An event of the person's own in their main calendar, in Bogotá's time. */
function ownEvent(
  google: Awaited<ReturnType<typeof fakeGoogle>>,
  id: string,
  date: string,
  hours: [string, string] | null,
  extra: Partial<FakeEvent> = {},
) {
  google.events.set(id, {
    id,
    calendarId: "primary",
    summary: "Personal",
    description: "",
    location: "",
    start: hours ? { dateTime: `${date}T${hours[0]}:00-05:00` } : { date },
    end: hours ? { dateTime: `${date}T${hours[1]}:00-05:00` } : { date: addDays(date, 1) },
    ...extra,
  });
}

/** An owner who takes online appointments in their main calendar, next to a colleague. */
async function mainCalendarShop(access: "separate" | "primary" = "primary") {
  const place = await shop(access);
  const { app, owner, base } = place;
  const online = (
    await owner.post(`${base}/services`, {
      name: "Reunión",
      durationMin: 60,
      priceAmount: 0,
      mode: "online",
    })
  ).body.service;
  const me = (await owner.get("/api/me")).body.user;
  const pablo = (
    await owner.post(`${base}/professionals`, {
      name: "Pablo",
      serviceIds: [online.id],
      linkedUserId: me.id,
    })
  ).body.professional;
  const juan = (
    await owner.post(`${base}/professionals`, { name: "Juan", serviceIds: [online.id] })
  ).body.professional;
  await owner.post(`${base}/members`, {
    name: "Juan",
    email: "juan@example.com",
    password: "juan-password-1",
    role: "professional",
    resourceId: juan.id,
  });
  const juanClient = await signIn(app, "juan@example.com", "juan-password-1");
  const free = async (resourceId: string) =>
    ((
      await app
        .client()
        .get(
          `/api/public/businesses/fte-barber/availability?serviceId=${online.id}&resourceId=${resourceId}&from=${place.date}&to=${place.date}`,
        )
    ).body.days[place.date] ?? []) as string[];
  return { ...place, online, pablo, juan, juanClient, free };
}

describe("the main calendar", () => {
  it("says what the business chose, with its names, in the events to come too", async () => {
    const { app, owner, google, base, date, online, pablo } = await mainCalendarShop();
    expect((await owner.get(`${base}/calendars`)).body).toEqual({ connected: false, main: false });
    await connect(owner, "code-owner");
    expect((await owner.get(`${base}/calendars`)).body).toEqual({ connected: true, main: true });
    await owner.patch(base, {
      bookingForm: {
        phone: "required",
        email: "optional",
        questions: [
          { id: "q-context", label: "Contexto", type: "textarea", required: false, options: [] },
          { id: "q-size", label: "Empleados", type: "text", required: false, options: [] },
        ],
      },
    });
    const booked = await app.client().post("/api/public/businesses/fte-barber/bookings", {
      serviceId: online.id,
      resourceId: pablo.id,
      date,
      time: "09:00",
      customer: {
        firstName: "Ana",
        lastName: "Pérez",
        phone: "+57 300 123 4567",
        email: "ana@example.com",
      },
      answers: { "q-context": "Quiere un agente", "q-size": "12" },
    });
    expect(booked.status).toBe(201);
    const { code } = booked.body.appointment;
    const [event] = [...google.events.values()];
    // Without choosing anything, everything goes, in this order.
    expect(event?.description.split("\n")).toEqual([
      "Negocio: FTE Barber Studio",
      "Cliente: Ana Pérez",
      "Teléfono: +57 300 1234567",
      "Correo: ana@example.com",
      `Servicio: ${online.name}`,
      "Profesional: Pablo",
      `Código de reserva: ${code}`,
      "Contexto: Quiere un agente",
      "Empleados: 12",
    ]);

    google.log.length = 0;
    const saved = await owner.patch(base, {
      eventDetails: {
        hidden: ["business", "phone", "email", "professional", "question:q-size"],
        labels: { code: "Reserva", "question:q-context": "Resumen" },
      },
    });
    expect(saved.status).toBe(200);
    expect(event?.description.split("\n")).toEqual([
      "Cliente: Ana Pérez",
      `Servicio: ${online.name}`,
      `Reserva: ${code}`,
      "Resumen: Quiere un agente",
    ]);
    // The customer isn't emailed about it.
    const writes = google.log.filter(({ method }) => method === "PATCH");
    expect(writes.map(({ sendUpdates }) => sendUpdates)).toEqual(["none"]);

    // Saving something else leaves the events alone.
    google.log.length = 0;
    await owner.patch(base, { description: "Otra" });
    expect(google.log).toEqual([]);
    // What an AI agent answers goes the same way.
    const { token } = (await owner.post(`${base}/api-keys`, { name: "WhatsApp", kind: "agent" }))
      .body;
    const agent = new Client({ name: "test-agent", version: "1.0.0" });
    await agent.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost:3000/fte-barber/mcp"), {
        fetch: (url, init) => Promise.resolve(app.app.request(String(url), init)),
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    await agent.callTool({
      name: "book_appointment",
      arguments: {
        service_id: online.id,
        professional_id: pablo.id,
        date,
        time: "11:00",
        customer: { first_name: "Leo", last_name: "Ruiz", phone: "+57 300 765 4321" },
        answers: { Contexto: "Tiene dos sedes" },
      },
    });
    const { description } = [...google.events.values()][1] ?? {};
    expect(description).toContain("Resumen: Tiene dos sedes");
    expect(description).not.toContain("Teléfono");

    // However much it writes, the customer gets the appointment and Google the event.
    const long = await agent.callTool({
      name: "book_appointment",
      arguments: {
        service_id: online.id,
        professional_id: pablo.id,
        date,
        time: "12:00",
        customer: { first_name: "Eva", last_name: "Mora", phone: "+57 300 765 4322" },
        answers: { "q-context": `${"a".repeat(4_998)}😀 y más`, "q-size": "b".repeat(6_000) },
      },
    });
    expect(long.isError).toBeFalsy();
    const from = new Date().toISOString();
    const to = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const agenda = (await owner.get(`${base}/appointments?from=${from}&to=${to}`)).body;
    expect(agenda.appointments.at(-1).answers.map((a: { value: string }) => a.value)).toEqual([
      `${"a".repeat(4_998)}…`,
      `${"b".repeat(4_999)}…`,
    ]);
    const shortened = async (hidden: string[]) => {
      await owner.patch(base, { eventDetails: { hidden, labels: {} } });
      return [...google.events.values()][2]?.description ?? "";
    };
    // One long text fits whole; two share the room, and what comes after them stays.
    expect(await shortened(["question:q-size"])).toContain("a".repeat(4_998));
    const both = await shortened([]);
    expect(both.length).toBeLessThanOrEqual(8_000);
    expect(both).toMatch(/Contexto: a{3000,}…\nEmpleados: b{3000,}…$/);

    const wrong = await owner.patch(base, { eventDetails: { hidden: ["notes"], labels: {} } });
    expect(wrong.status).toBe(400);
  });

  it("copies an owner's own appointments there, with the call and the guest", async () => {
    const { owner, google, base, date, online, pablo, juan, juanClient, book } =
      await mainCalendarShop();
    await connect(owner, "code-owner");
    await connect(juanClient, "code-juan");
    const view = (await owner.get("/api/me/calendar")).body;
    expect(view).toMatchObject({ access: "primary", connection: { access: "primary" } });
    expect(view.businesses[0]).toMatchObject({
      enabled: true,
      resourceIds: [],
      ownResourceId: pablo.id,
      blocksTimes: true,
    });

    const mine = (await book(online.id, "09:00", pablo.id)).body.appointment;
    expect(mine.meetingUrl).toContain("https://meet.google.com/");
    expect(google.calendars.size).toBe(0);
    expect([...google.events.values()]).toEqual([
      expect.objectContaining({
        calendarId: "primary",
        summary: "FTE Barber Studio · Ana Pérez",
        description: expect.stringContaining("Negocio: FTE Barber Studio"),
        attendees: [expect.objectContaining({ email: "ana@example.com" })],
      }),
    ]);
    // It's free: the event the customer sees says nothing about money.
    expect([...google.events.values()][0]?.description).not.toContain("Precio");

    // Juan's go to Juan's only.
    await book(online.id, "11:00", juan.id);
    expect(google.events.size).toBe(2);

    // It follows a move and a cancellation.
    const [event] = [...google.events.values()];
    const moved = await owner.patch(`${base}/appointments/${mine.id}`, {
      serviceId: online.id,
      resourceId: pablo.id,
      date,
      time: "10:00",
    });
    expect(event?.start.dateTime).toBe(moved.body.appointment.startsAt);
    await owner.post(`${base}/appointments/${mine.id}/cancel`);
    expect(google.events.has(event?.id ?? "")).toBe(false);
  });

  it("doesn't offer or book the hours its owner has taken", async () => {
    const { owner, google, date, online, pablo, free, book } = await mainCalendarShop();
    await connect(owner, "code-owner");
    expect(await free(pablo.id)).toContain("10:00");
    ownEvent(google, "dentist", date, ["10:00", "11:00"]);

    // Read a moment ago: the page still shows it, but it can't be booked.
    expect((await book(online.id, "10:00", pablo.id)).status).toBe(409);
    expect(await free(pablo.id)).toEqual(["09:00", "11:00", "11:30", "12:00"]);

    // What doesn't take time doesn't count.
    google.events.clear();
    ownEvent(google, "free", date, ["09:00", "13:00"], { transparency: "transparent" });
    ownEvent(google, "off", date, ["09:00", "13:00"], { status: "cancelled" });
    ownEvent(google, "office", date, null, { eventType: "workingLocation" });
    ownEvent(google, "no", date, ["09:00", "13:00"], {
      attendees: [{ self: true, responseStatus: "declined" }],
    });
    expect((await book(online.id, "09:00", pablo.id)).status).toBe(201);
  });

  it("shows the team those hours in the agenda: when, not what, and never twice", async () => {
    const { owner, google, base, date, online, pablo, juan, juanClient, book } =
      await mainCalendarShop();
    const path = (from = "00:00:00", days = 1) => {
      const start = Date.parse(`${date}T${from}-05:00`);
      return `${base}/time-blocks/outside?${new URLSearchParams({
        from: new Date(start).toISOString(),
        to: new Date(start + days * 86_400_000).toISOString(),
      })}`;
    };
    const at = (time: string) => new Date(`${date}T${time}:00-05:00`).toISOString();
    expect((await owner.get(path())).body).toEqual({ available: false, busy: [] });

    // Its own copy of an appointment is already in the agenda.
    await connect(owner, "code-owner");
    await book(online.id, "09:00", pablo.id);
    ownEvent(google, "dentist", date, ["11:00", "12:00"]);
    // Right after it, and another at the very same time: two stretches, not one long one or three.
    ownEvent(google, "lunch", date, ["12:00", "13:00"]);
    ownEvent(google, "lunch with Ana", date, ["12:00", "13:00"]);
    const whose = { resourceId: pablo.id, resourceName: "Pablo" };
    expect((await owner.get(path())).body).toEqual({
      available: true,
      busy: [
        { ...whose, startsAt: at("11:00"), endsAt: at("12:00") },
        { ...whose, startsAt: at("12:00"), endsAt: at("13:00") },
      ],
    });
    // Cut to what was asked for.
    expect((await owner.get(path("12:30:00"))).body.busy).toEqual([
      { ...whose, startsAt: at("12:30"), endsAt: at("13:00") },
    ]);

    // Professionals see their own only; without a calendar of theirs, nothing.
    expect((await juanClient.get(path())).body).toEqual({ available: false, busy: [] });
    await connect(juanClient, "code-juan");
    const own = (await juanClient.get(path())).body;
    expect(own.available).toBe(true);
    expect(new Set(own.busy.map((item: { resourceId: string }) => item.resourceId))).toEqual(
      new Set([juan.id]),
    );

    expect((await owner.get(path("00:00:00", 90))).status).toBe(400);
  });

  it("an all-day event closes the day, unless its owner doesn't want theirs counted", async () => {
    const { owner, google, business, date, pablo, free } = await mainCalendarShop();
    ownEvent(google, "trip", date, null);
    await connect(owner, "code-owner");
    expect(await free(pablo.id)).toEqual([]);

    const off = await owner.patch("/api/me/calendar", {
      businessId: business.id,
      enabled: true,
      blocksTimes: false,
    });
    expect(off.body.businesses[0]).toMatchObject({ blocksTimes: false, resourceIds: [] });
    expect(await free(pablo.id)).toContain("09:00");
  });

  it("its own copies don't block a move, and Google being down doesn't stop bookings", async () => {
    const { owner, google, base, date, online, pablo, book } = await mainCalendarShop();
    await connect(owner, "code-owner");
    const booked = (await book(online.id, "09:00", pablo.id)).body.appointment;
    const moved = await owner.patch(`${base}/appointments/${booked.id}`, {
      serviceId: online.id,
      resourceId: pablo.id,
      date,
      time: "09:30",
    });
    expect(moved.status).toBe(200);

    google.state.failReads = true;
    const other = await owner.post(`${base}/appointments`, {
      serviceId: online.id,
      resourceId: pablo.id,
      date,
      time: "11:00",
      customer: { firstName: "Luz", lastName: "Mar", phone: "+57 300 765 4321", email: "" },
    });
    expect(other.status).toBe(201);
  });

  it("what someone has in another business takes their time in this one", async () => {
    const { owner, google, date, pablo, free } = await mainCalendarShop();
    const second = (
      await owner.post("/api/businesses", {
        name: "Otro",
        slug: "otro-negocio",
        timezone: "America/Bogota",
        currency: "COP",
        locale: "es",
      })
    ).body.business;
    const base = `/api/businesses/${second.id}`;
    const service = (
      await owner.post(`${base}/services`, { name: "Asesoría", durationMin: 60, priceAmount: 0 })
    ).body.service;
    const me = (await owner.get("/api/me")).body.user;
    const mine = (
      await owner.post(`${base}/professionals`, {
        name: "Pablo",
        serviceIds: [service.id],
        linkedUserId: me.id,
      })
    ).body.professional;
    const helper = (
      await owner.post(`${base}/professionals`, { name: "Luis", serviceIds: [service.id] })
    ).body.professional;
    await connect(owner, "code-owner");
    // They follow the other business's whole team, which isn't their own time.
    await owner.patch("/api/me/calendar", {
      businessId: second.id,
      enabled: true,
      resourceIds: null,
    });
    const at = (time: string, resourceId: string, phone: string) =>
      owner.post(`${base}/appointments`, {
        serviceId: service.id,
        resourceId,
        date,
        time,
        customer: { firstName: "Luz", lastName: "Mar", phone, email: "" },
      });
    expect((await at("09:00", mine.id, "+57 300 765 4321")).status).toBe(201);
    expect((await at("11:00", helper.id, "+57 300 765 4322")).status).toBe(201);
    expect(google.events.size).toBe(2);
    expect(await free(pablo.id)).toEqual(["10:00", "10:30", "11:00", "11:30", "12:00"]);
  });

  it("asks owners and admins which professional they are, business by business", async () => {
    const { app, owner, google, base, business, online, pablo, juan, book } =
      await mainCalendarShop();
    const profile = (resourceId: string | null, client = owner) =>
      client.put("/api/me/calendar/profile", { businessId: business.id, resourceId });
    const place = (res: { body: { businesses: unknown[] } }) => res.body.businesses[0];
    // How Pablo is set up as a professional isn't touched.
    await owner.patch(`${base}/professionals/${pablo.id}`, {
      linkedUserId: null,
      serviceCommission: 40,
    });
    await connect(owner, "code-owner");
    expect(place(await owner.get("/api/me/calendar"))).toMatchObject({
      enabled: false,
      ownResourceId: null,
      professionals: [
        { id: pablo.id, taken: false },
        { id: juan.id, taken: true },
      ],
    });

    // Saying who they are turns their own appointments on.
    expect(place(await profile(pablo.id))).toMatchObject({
      enabled: true,
      ownResourceId: pablo.id,
      resourceIds: [],
    });
    const team = (await owner.get(`${base}/professionals`)).body.professionals;
    expect(team[0]).toMatchObject({ id: pablo.id, serviceCommission: 40 });
    expect((await book(online.id, "09:00", pablo.id)).status).toBe(201);
    expect(google.events.size).toBe(1);

    // Not anymore: what was sent goes, and the business is off.
    expect(place(await profile(null))).toMatchObject({ enabled: false, ownResourceId: null });
    expect(google.events.size).toBe(0);

    // Not someone else, nor someone who isn't there, nor for professionals.
    const taken = await profile(juan.id);
    expect(taken.status).toBe(409);
    expect(taken.body.error.fields).toEqual({ resourceId: "profile_taken" });
    expect((await profile("nobody")).status).toBe(404);
    const colleague = await signIn(app, "juan@example.com", "juan-password-1");
    expect((await profile(pablo.id, colleague)).status).toBe(403);

    // Another admin can't take it from them either.
    await profile(pablo.id);
    await owner.post(`${base}/members`, {
      name: "Ana",
      email: "ana@example.com",
      password: "ana-password-1",
      role: "admin",
    });
    const ana = await signIn(app, "ana@example.com", "ana-password-1");
    expect((await profile(pablo.id, ana)).status).toBe(409);
    expect(place(await owner.get("/api/me/calendar"))).toMatchObject({ ownResourceId: pablo.id });
  });

  it("moves what's to come when someone with separate calendars connects again", async () => {
    const { owner, google, askFor, online, pablo, book } = await mainCalendarShop("separate");
    await connect(owner, "code-owner");
    const booked = (await book(online.id, "09:00", pablo.id)).body.appointment;
    const [event] = [...google.events.values()];
    expect(event?.calendarId).toContain("group.calendar");

    askFor("primary");
    expect((await owner.get("/api/me/calendar")).body).toMatchObject({
      access: "primary",
      connection: { access: "separate" },
    });
    await connect(owner, "code-owner");
    // The same event, with the same call and guest; the old calendar isn't deleted.
    expect(google.events.size).toBe(1);
    expect(google.events.get(event?.id ?? "")).toMatchObject({
      calendarId: "primary",
      hangoutLink: booked.meetingUrl,
    });
    expect(google.calendars.size).toBe(1);
  });

  it("writes them again when Google doesn't let them move", async () => {
    const { owner, google, base, askFor, date, online, pablo, book } =
      await mainCalendarShop("separate");
    await connect(owner, "code-owner");
    const booked = (await book(online.id, "09:00", pablo.id)).body.appointment;
    askFor("primary");
    google.state.failMoves = true;
    await connect(owner, "code-owner");
    const events = [...google.events.values()];
    expect(events).toEqual([expect.objectContaining({ calendarId: "primary" })]);
    expect(events[0]?.hangoutLink).not.toBe(booked.meetingUrl);
    const { appointments } = (
      await owner.get(
        `${base}/appointments?from=${date}T00:00:00Z&to=${addDays(date, 1)}T00:00:00Z`,
      )
    ).body;
    expect(appointments[0].meetingUrl).toBe(events[0]?.hangoutLink);
  });

  it("disconnecting takes out what's to come and leaves the person's own events", async () => {
    const { owner, google, date, online, pablo, book } = await mainCalendarShop();
    await connect(owner, "code-owner");
    ownEvent(google, "dentist", date, ["12:00", "13:00"]);
    await book(online.id, "09:00", pablo.id);
    expect(google.events.size).toBe(2);
    expect((await owner.delete("/api/me/calendar")).status).toBe(200);
    expect([...google.events.keys()]).toEqual(["dentist"]);
  });

  it("finds what it left when someone who kept it connects again", async () => {
    const { owner, google, base, date, online, pablo, book, free } = await mainCalendarShop();
    await connect(owner, "code-owner");
    ownEvent(google, "dentist", date, ["12:00", "12:30"]);
    const kept = (await book(online.id, "09:00", pablo.id)).body.appointment;
    await owner.post(`${base}/time-blocks`, {
      resourceId: pablo.id,
      date,
      start: "10:00",
      end: "11:00",
      reason: "Médico",
    });
    const before = [...google.events.keys()].sort();
    expect(before).toHaveLength(3);

    await owner.delete("/api/me/calendar?calendars=keep");
    google.log.length = 0;
    await connect(owner, "code-owner");
    // The same events, with the same call, and the customer isn't written to again.
    expect([...google.events.keys()].sort()).toEqual(before);
    expect([...google.events.values()].filter((event) => event.hangoutLink)).toEqual([
      expect.objectContaining({ hangoutLink: kept.meetingUrl }),
    ]);
    expect(google.log.filter((call) => call.sendUpdates === "all")).toEqual([]);

    // They're followed as before: once cancelled, the event goes and the hour is free.
    expect((await owner.post(`${base}/appointments/${kept.id}/cancel`)).status).toBe(200);
    expect(google.events.size).toBe(2);
    expect(await free(pablo.id)).toContain("09:00");
  });

  it("puts right what changed while it was disconnected, and nothing of anyone else's", async () => {
    const { owner, juanClient, google, base, date, online, pablo, juan, book, free } =
      await mainCalendarShop();
    await connect(owner, "code-owner");
    // Two people with the same Google account: each one's copies are their own.
    await connect(juanClient, "code-owner");
    await book(online.id, "12:00", juan.id);
    const cancelled = (await book(online.id, "09:00", pablo.id)).body.appointment;
    const moved = (await book(online.id, "10:00", pablo.id)).body.appointment;
    ownEvent(google, "dentist", date, ["12:00", "12:30"]);
    expect(google.events.size).toBe(4);

    await owner.delete("/api/me/calendar?calendars=keep");
    await owner.post(`${base}/appointments/${cancelled.id}/cancel`);
    const move = await owner.patch(`${base}/appointments/${moved.id}`, {
      serviceId: online.id,
      resourceId: pablo.id,
      date,
      time: "11:00",
    });
    expect(move.status).toBe(200);
    await connect(owner, "code-owner");

    expect(google.events.size).toBe(3);
    expect(google.events.has("dentist")).toBe(true);
    expect(await free(pablo.id)).toContain("10:00");
    expect(await free(pablo.id)).not.toContain("11:00");
  });

  it("copies blocked time to whoever's it is, and takes it out with the block", async () => {
    const { owner, google, base, date, pablo, juan, free } = await mainCalendarShop();
    await connect(owner, "code-owner");
    await owner.post(`${base}/time-blocks`, {
      resourceId: juan.id,
      date,
      start: "09:00",
      end: "10:00",
    });
    expect(google.events.size).toBe(0);
    const { block } = (
      await owner.post(`${base}/time-blocks`, {
        resourceId: pablo.id,
        date,
        start: "09:00",
        end: "11:00",
        reason: "Médico",
      })
    ).body;
    expect([...google.events.values()]).toEqual([
      expect.objectContaining({ calendarId: "primary", summary: "Médico" }),
    ]);
    expect(await free(pablo.id)).toEqual(["11:00", "11:30", "12:00"]);
    expect((await owner.delete(`${base}/time-blocks/${block.id}`)).status).toBe(204);
    expect(google.events.size).toBe(0);
    expect(await free(pablo.id)).toContain("09:00");
  });
});

/** A business in Bogotá (UTC-5 all year) with an online and an in-person service. */
async function awayShop() {
  const { app, owner, base, date } = await shop();
  await connect(owner, "code-owner");
  const service = async (name: string, mode: string) =>
    (await owner.post(`${base}/services`, { name, mode, durationMin: 60, priceAmount: 0 })).body
      .service;
  const call = await service("Asesoría", "online");
  const haircut = await service("Corte", "in_person");
  const customer = app.client();
  let n = 0;
  const book = (serviceId: string, time: string, customerTimeZone?: string) =>
    customer.post("/api/public/businesses/fte-barber/bookings", {
      serviceId,
      resourceId: null,
      date,
      time,
      customerTimeZone,
      customer: {
        firstName: "Ana",
        lastName: `Pérez ${++n}`,
        phone: `+57 300 123 45${10 + n}`,
        email: `ana${n}@example.com`,
      },
    });
  const agent = async () => {
    const { token } = (await owner.post(`${base}/api-keys`, { name: "WhatsApp", kind: "agent" }))
      .body;
    const client = new Client({ name: "test-agent", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost:3000/fte-barber/mcp"), {
        fetch: (url, init) => Promise.resolve(app.app.request(String(url), init)),
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      const text = result.content[0]?.text ?? "";
      // biome-ignore lint/suspicious/noExplicitAny: tests read tool results ad hoc.
      return result.isError ? { error: text } : (JSON.parse(text) as any);
    };
  };
  return { app, owner, base, call, haircut, date, book, agent };
}

describe("the customer's time zone", () => {
  it("stays with an online appointment, and only when it isn't the business's", async () => {
    const { call, haircut, date, book } = await awayShop();
    const away = await book(call.id, "09:00", "America/Mexico_City");
    expect(away.status).toBe(201);
    // Booked at the business's 9:00, whatever the customer's clock says.
    expect(away.body.appointment).toMatchObject({
      date,
      time: "09:00",
      startsAt: `${date}T14:00:00.000Z`,
      customerTimeZone: "America/Mexico_City",
    });
    const zoneOf = async (...args: Parameters<typeof book>) =>
      (await book(...args)).body.appointment.customerTimeZone;
    expect(await zoneOf(call.id, "10:00", "America/Bogota")).toBeNull();
    // In person, the time that counts is the one at the door.
    expect(await zoneOf(haircut.id, "11:00", "America/Mexico_City")).toBeNull();
    // A zone nobody knows doesn't cost anyone the booking.
    expect(await zoneOf(call.id, "12:00", "Mars/Olympus")).toBeNull();
  });

  it("is the one messages to the customer use, not what other systems get", async () => {
    const { app, owner, base, call, date, book } = await awayShop();
    const flow = await owner.post(`${base}/automations`, {
      name: "Aviso",
      trigger: "created",
      actions: [
        {
          id: "mail",
          type: "email",
          template: "appointment_reminder",
          language: "es",
          subject: "Tu cita",
          body: "{{appointment.date}} {{appointment.time}} ({{business.time_zone}})",
        },
        {
          id: "hook",
          type: "webhook",
          url: "https://example.com/hook",
          fields: ["appointment.date", "appointment.time"],
        },
      ],
    });
    expect(flow.status).toBe(201);
    const sent = async (code: string) => {
      const rows = await app.db
        .select({ channel: automationDeliveries.channel, payload: automationDeliveries.payload })
        .from(automationDeliveries)
        .innerJoin(appointments, eq(appointments.id, automationDeliveries.appointmentId))
        .where(eq(appointments.code, code));
      return Object.fromEntries(rows.map((row) => [row.channel, JSON.stringify(row.payload)]));
    };
    // Tokyo is 14 hours ahead: the same call is at 23:00 there.
    const far = await sent((await book(call.id, "09:00", "Asia/Tokyo")).body.appointment.code);
    expect(far.email).toContain(`${date} 23:00 (Asia/Tokyo)`);
    expect(far.webhook).toContain("09:00");
    // From 10:00 on, it's already the next day there.
    const next = await sent((await book(call.id, "10:00", "Asia/Tokyo")).body.appointment.code);
    expect(next.email).toContain(`${addDays(date, 1)} 00:00 (Asia/Tokyo)`);
    const home = await sent((await book(call.id, "11:00")).body.appointment.code);
    expect(home.email).toContain(`${date} 11:00 (America/Bogota)`);
  });

  it("leaves the video call as it is: its whole link, or only its ID for a template button", async () => {
    const { app, owner, base, call, book } = await awayShop();
    const flow = await owner.post(`${base}/automations`, {
      name: "Recordatorio",
      trigger: "created",
      actions: [
        {
          id: "hook",
          type: "webhook",
          url: "https://example.com/hook",
          body: "json",
          json: '{"link": "{{appointment.meeting_link}}", "buttons": ["{{appointment.meeting_id}}", ""]}',
        },
      ],
    });
    expect(flow.status).toBe(201);
    const { code, meetingUrl } = (await book(call.id, "09:00")).body.appointment;
    const [row] = await app.db
      .select({ payload: automationDeliveries.payload })
      .from(automationDeliveries)
      .innerJoin(appointments, eq(appointments.id, automationDeliveries.appointmentId))
      .where(eq(appointments.code, code));
    expect(meetingUrl).toMatch(/^https:\/\/meet\.google\.com\/.+/);
    expect(row?.payload).toEqual({
      link: meetingUrl,
      buttons: [meetingUrl.replace("https://meet.google.com/", ""), ""],
    });
  });

  it("gives AI agents each time already on the customer's clock", async () => {
    const { call, haircut, date, agent } = await awayShop();
    const run = await agent();
    const zone = { customer_time_zone: "Asia/Tokyo" };
    const free = await run("find_available_times", { service_id: call.id, date, ...zone });
    expect(free).toMatchObject({ time_zone: "America/Bogota", customer_time_zone: "Asia/Tokyo" });
    const at = (time: string) =>
      free.days[0].times.find((slot: { time: string }) => slot.time === time);
    expect(at("09:00")).toMatchObject({ customer_date: date, customer_time: "23:00" });
    expect(at("10:00")).toMatchObject({ customer_date: addDays(date, 1), customer_time: "00:00" });
    const soonest = await run("find_next_available", { service_id: call.id, ...zone });
    expect(soonest.times[0]).toHaveProperty("customer_time");

    const plain = await run("find_available_times", { service_id: call.id, date });
    expect(plain.days[0].times[0]).toEqual({ time: "09:00", professionals: [] });
    const inPerson = await run("find_available_times", { service_id: haircut.id, date, ...zone });
    expect(inPerson.days[0].times[0]).not.toHaveProperty("customer_time");
    const wrong = await run("find_available_times", {
      service_id: call.id,
      date,
      customer_time_zone: "Japan time",
    });
    expect(wrong.error).toContain("IANA");

    const booked = await run("book_appointment", {
      service_id: call.id,
      date,
      time: "10:00",
      customer: { first_name: "Ana", last_name: "Pérez", phone: "+573001234599", email: "a@b.co" },
      ...zone,
    });
    const clock = {
      date,
      time: "10:00",
      customer_date: addDays(date, 1),
      customer_time: "00:00",
      customer_time_zone: "Asia/Tokyo",
    };
    expect(booked).toMatchObject({ booked: true, ...clock });
    // Moving it keeps where the customer is.
    const moved = await run("reschedule_appointment", {
      code: booked.code,
      phone_or_email: "+573001234599",
      date,
      time: "09:00",
    });
    expect(moved).toMatchObject({ moved: true, time: "09:00", customer_time: "23:00" });
  });
});
