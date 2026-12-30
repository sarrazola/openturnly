import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Config, GoogleSettings } from "../config.ts";
import type { CalendarAccess } from "../db/schema.ts";

/**
 * Google's side of connected calendars: the consent that grants access, the tokens, and the
 * few Calendar API calls the sync makes. One calendar permission is asked for, by
 * `calendarAccess` (see config.ts):
 *
 * - "separate": `calendar.app.created`, which reaches the calendars the install creates in the
 *   person's account and nothing else: never their own events.
 * - "primary": `calendar.events.owned`, to write to their main calendar and to read when it's
 *   busy. Of their own events only the times are asked for, never the titles or the guests.
 *
 * Plain `fetch`, no SDK.
 */

export const CALENDAR_SCOPES: Record<CalendarAccess, string> = {
  separate: "https://www.googleapis.com/auth/calendar.app.created",
  primary: "https://www.googleapis.com/auth/calendar.events.owned",
};
/** Google's name for the main calendar of whoever the token belongs to. */
export const PRIMARY_CALENDAR = "primary";
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
/** How long someone has to answer Google's consent screen. */
const STATE_TTL_MS = 15 * 60_000;
/** Any single call to Google; the sync tries again later when one is slow. */
const REQUEST_TIMEOUT_MS = 8_000;
/** Reading busy times: a customer is waiting for the free ones. */
const BUSY_TIMEOUT_MS = 4_000;
/** Google's largest page, and how many are read: far more than anyone's two months. */
const BUSY_PAGE_SIZE = 2_500;
const BUSY_MAX_PAGES = 4;

export class GoogleError extends Error {
  readonly status: number;
  /** Google's reason ("invalid_grant", "notFound"…) when it gave one. */
  readonly reason: string;

  constructor(status: number, reason: string, message: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }

  /** The person took the access back, or it lapsed: only connecting again fixes it. */
  get revoked() {
    return this.reason === "invalid_grant" || this.reason === "unauthorized_client";
  }

  /** The calendar or the event isn't there anymore (deleted in Google, for example). */
  get gone() {
    return this.status === 404 || this.status === 410;
  }
}

// --- The consent round trip -------------------------------------------------------------

/** What the `state` parameter carries through Google's consent screen. */
export type ConsentState = {
  /** The person who started it: only they can finish it. */
  userId: string;
  /** The address the person started from, where they come back to. */
  origin: string;
  /** A path on that address to land on afterwards. */
  returnTo: string;
  /** Started in the phone app: its URL scheme, where the answer goes for the app to finish. */
  appScheme?: string;
  expiresAt: number;
};

function stateKey(secret: string) {
  return createHash("sha256").update(`google-consent-state:${secret}`).digest();
}

/** Signed, so nobody can finish someone else's connection or send them somewhere else. */
export function signState(
  secret: string,
  state: Omit<ConsentState, "expiresAt">,
  now = Date.now(),
) {
  const payload = Buffer.from(
    JSON.stringify({
      u: state.userId,
      o: state.origin,
      r: state.returnTo,
      ...(state.appScheme ? { a: state.appScheme } : {}),
      e: now + STATE_TTL_MS,
      n: randomBytes(8).toString("base64url"),
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", stateKey(secret)).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

/** The state if it's this install's own, untouched and recent; null otherwise. */
export function readState(secret: string, state: string, now = Date.now()): ConsentState | null {
  const [payload, signature] = state.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", stateKey(secret)).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = parseClaims(payload);
  if (!claims || claims.expiresAt < now) return null;
  return claims;
}

/**
 * The address a consent started from, read without checking the signature. Google answers
 * on the one registered redirect address; an install reached under several hostnames reads
 * this there to pass the answer on to where the person was. The callback, on arrival, checks
 * everything again.
 */
export function stateOrigin(state: string): string | null {
  const claims = parseClaims(state.split(".")[0] ?? "");
  return claims?.origin ?? null;
}

function parseClaims(payload: string): ConsentState | null {
  try {
    const raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (
      typeof raw.u !== "string" ||
      typeof raw.o !== "string" ||
      typeof raw.r !== "string" ||
      typeof raw.e !== "number"
    ) {
      return null;
    }
    return {
      userId: raw.u,
      origin: raw.o,
      returnTo: raw.r,
      ...(typeof raw.a === "string" ? { appScheme: raw.a } : {}),
      expiresAt: raw.e,
    };
  } catch {
    return null;
  }
}

/** Google's consent screen for these scopes, coming back with a refresh token. */
export function consentUrl(google: GoogleSettings, state: string) {
  const params = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: google.redirectUrl,
    response_type: "code",
    scope: ["openid", "email", CALENDAR_SCOPES[google.calendarAccess]].join(" "),
    access_type: "offline",
    // Asked every time, so Google always hands out a refresh token, even on reconnecting.
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  });
  return `${AUTHORIZE_URL}?${params}`;
}

export type GrantedTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  /** Google's id for the account, and its address. */
  accountId: string;
  email: string | null;
  /** What was granted; null when the person unticked the calendar on the consent screen. */
  access: CalendarAccess | null;
};

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
};

async function tokenRequest(config: Config, params: Record<string, string>) {
  const res = await fetch(`${config.googleOauthUrl}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !body.access_token) {
    throw new GoogleError(
      res.status,
      body.error ?? "token_failed",
      body.error_description ?? body.error ?? `token request failed (${res.status})`,
    );
  }
  return body;
}

/** Trades the code Google sent back for the person's tokens. */
export async function exchangeCode(
  config: Config,
  google: GoogleSettings,
  code: string,
  now = Date.now(),
): Promise<GrantedTokens> {
  const body = await tokenRequest(config, {
    code,
    client_id: google.clientId,
    client_secret: google.clientSecret,
    redirect_uri: google.redirectUrl,
    grant_type: "authorization_code",
  });
  if (!body.refresh_token) throw new GoogleError(400, "no_refresh_token", "no refresh token");
  // Straight from Google's token endpoint over TLS, so its signature needn't be checked.
  const claims = body.id_token ? decodeJwtPayload(body.id_token) : null;
  const accountId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!accountId) throw new GoogleError(400, "no_account", "no account id");
  return {
    accessToken: body.access_token ?? "",
    refreshToken: body.refresh_token,
    expiresAt: new Date(now + (body.expires_in ?? 3600) * 1000),
    accountId,
    email: typeof claims?.email === "string" ? claims.email : null,
    access: (body.scope ?? "").split(" ").includes(CALENDAR_SCOPES[google.calendarAccess])
      ? google.calendarAccess
      : null,
  };
}

/** A fresh access token from the stored refresh token. */
export async function refreshAccessToken(
  config: Config,
  google: GoogleSettings,
  refreshToken: string,
  now = Date.now(),
) {
  const body = await tokenRequest(config, {
    refresh_token: refreshToken,
    client_id: google.clientId,
    client_secret: google.clientSecret,
    grant_type: "refresh_token",
  });
  return {
    accessToken: body.access_token ?? "",
    expiresAt: new Date(now + (body.expires_in ?? 3600) * 1000),
  };
}

/** Takes the install's access back from the person's account. Best effort. */
export async function revokeToken(config: Config, token: string) {
  try {
    await fetch(`${config.googleOauthUrl}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("google: could not revoke a token", error);
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// --- Calendar API -----------------------------------------------------------------------

/**
 * Marks the events written here, out of sight in Google, so they're known again after someone
 * disconnects without deleting them.
 */
const BUSINESS_MARK = "openturnlyBusiness";
const COPY_MARK = "openturnlyCopy";

/** The mark of a copy: its business, and the appointment or time block it's of. */
export function copyMark(businessId: string, copyOf: string) {
  return { private: { [BUSINESS_MARK]: businessId, [COPY_MARK]: copyOf } };
}

export type GoogleEventInput = {
  summary: string;
  description: string;
  location: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  attendees?: { email: string; displayName?: string }[];
  extendedProperties: ReturnType<typeof copyMark>;
};

/** An event as Google keeps it. A deleted one can still be asked for: it's `cancelled`. */
export type GoogleEvent = {
  id: string;
  hangoutLink?: string;
  status?: string;
  start?: { dateTime?: string };
  end?: { dateTime?: string };
  attendees?: unknown[];
};

export type SendUpdates = "all" | "none";

/** An event as far as whether it takes time goes: nothing about what it is or who's in it. */
export type GoogleBusyEvent = {
  id: string;
  /** A moment, or for all-day events a date ("YYYY-MM-DD"; the end one isn't included). */
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  /** The business it was written for, when it's a copy made here. */
  businessId?: string;
};

/** A copy made here that's still in someone's main calendar. */
export type GoogleKeptCopy = {
  id: string;
  /** The appointment or time block it's of. */
  copyOf: string;
  start: Date;
  end: Date;
  withGuest: boolean;
};

type ListedEvent = Partial<GoogleBusyEvent> & {
  extendedProperties?: { private?: Record<string, string> };
  status?: string;
  transparency?: string;
  eventType?: string;
  attendees?: { self?: boolean; responseStatus?: string }[];
};

/** Not cancelled, shown as busy, not where they work from today, and not turned down. */
function takesTime(event: ListedEvent): event is ListedEvent & GoogleBusyEvent {
  return (
    Boolean(event.id && event.start && event.end) &&
    event.status !== "cancelled" &&
    event.transparency !== "transparent" &&
    event.eventType !== "workingLocation" &&
    !event.attendees?.some((guest) => guest.self && guest.responseStatus === "declined")
  );
}

export function createGoogleCalendarApi(config: Config) {
  const base = `${config.googleApiUrl}/calendar/v3`;

  const call = async <T>(
    token: string,
    method: string,
    path: string,
    {
      body,
      query,
      timeoutMs = REQUEST_TIMEOUT_MS,
    }: { body?: unknown; query?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<T> => {
    const url = `${base}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      const error = json.error as
        | { message?: string; errors?: { reason?: string }[]; status?: string }
        | undefined;
      throw new GoogleError(
        res.status,
        error?.errors?.[0]?.reason ?? error?.status ?? "request_failed",
        error?.message ?? `Google Calendar answered ${res.status}`,
      );
    }
    return json as T;
  };

  const calendarPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}`;
  const eventPath = (calendarId: string, eventId: string) =>
    `${calendarPath(calendarId)}/events/${encodeURIComponent(eventId)}`;

  return {
    async createCalendar(token: string, input: { summary: string; timeZone: string }) {
      const created = await call<{ id: string }>(token, "POST", "/calendars", { body: input });
      return created.id;
    },

    async updateCalendar(
      token: string,
      calendarId: string,
      input: { summary: string; timeZone: string },
    ) {
      await call(token, "PATCH", calendarPath(calendarId), { body: input });
    },

    async deleteCalendar(token: string, calendarId: string) {
      await call(token, "DELETE", calendarPath(calendarId));
    },

    async getEvent(token: string, calendarId: string, eventId: string) {
      return call<GoogleEvent>(token, "GET", eventPath(calendarId, eventId));
    },

    /**
     * A new event; with `meeting`, Google adds a Meet video call to it. With an `id` of our own,
     * Google refuses a second one with the same (409), whoever sends it.
     */
    async insertEvent(
      token: string,
      calendarId: string,
      event: GoogleEventInput & { id?: string },
      { meeting, sendUpdates }: { meeting: boolean; sendUpdates: SendUpdates },
    ) {
      return call<GoogleEvent>(token, "POST", `${calendarPath(calendarId)}/events`, {
        body: meeting ? { ...event, conferenceData: meetingRequest() } : event,
        query: { sendUpdates, ...(meeting ? { conferenceDataVersion: "1" } : {}) },
      });
    },

    /** Rewrites the event's fields; a call it already has stays. */
    async patchEvent(
      token: string,
      calendarId: string,
      eventId: string,
      event: GoogleEventInput,
      { meeting, sendUpdates }: { meeting: boolean; sendUpdates: SendUpdates },
    ) {
      return call<GoogleEvent>(token, "PATCH", eventPath(calendarId, eventId), {
        body: meeting ? { ...event, conferenceData: meetingRequest() } : event,
        query: { sendUpdates, ...(meeting ? { conferenceDataVersion: "1" } : {}) },
      });
    },

    async deleteEvent(
      token: string,
      calendarId: string,
      eventId: string,
      sendUpdates: SendUpdates,
    ) {
      await call(token, "DELETE", eventPath(calendarId, eventId), { query: { sendUpdates } });
    },

    /** Takes an event to another of the person's calendars, call and guests included. */
    async moveEvent(token: string, calendarId: string, eventId: string, destination: string) {
      return call<GoogleEvent>(token, "POST", `${eventPath(calendarId, eventId)}/move`, {
        query: { destination, sendUpdates: "none" },
      });
    },

    /** What takes time in the person's main calendar between two moments. */
    async listBusy(token: string, from: Date, to: Date): Promise<GoogleBusyEvent[]> {
      const busy: GoogleBusyEvent[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < BUSY_MAX_PAGES; page++) {
        const result = await call<{ items?: ListedEvent[]; nextPageToken?: string }>(
          token,
          "GET",
          `${calendarPath(PRIMARY_CALENDAR)}/events`,
          {
            timeoutMs: BUSY_TIMEOUT_MS,
            query: {
              timeMin: from.toISOString(),
              timeMax: to.toISOString(),
              // Each occurrence of what repeats, on its own.
              singleEvents: "true",
              maxResults: String(BUSY_PAGE_SIZE),
              // Only what tells whether it takes time, and the mark of the copies made here: no
              // titles, descriptions or guests' names.
              fields:
                "nextPageToken,items(id,status,transparency,eventType,start,end,attendees(self,responseStatus),extendedProperties(private))",
              ...(pageToken ? { pageToken } : {}),
            },
          },
        );
        for (const event of result.items ?? []) {
          if (!takesTime(event)) continue;
          const businessId = event.extendedProperties?.private?.[BUSINESS_MARK];
          busy.push({
            id: event.id,
            start: event.start,
            end: event.end,
            ...(businessId ? { businessId } : {}),
          });
        }
        pageToken = result.nextPageToken;
        if (!pageToken) break;
      }
      return busy;
    },

    /** The copies of a business made here that are in the person's main calendar. */
    async listCopies(token: string, businessId: string, from: Date): Promise<GoogleKeptCopy[]> {
      const copies: GoogleKeptCopy[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < BUSY_MAX_PAGES; page++) {
        const result = await call<{ items?: ListedEvent[]; nextPageToken?: string }>(
          token,
          "GET",
          `${calendarPath(PRIMARY_CALENDAR)}/events`,
          {
            query: {
              privateExtendedProperty: `${BUSINESS_MARK}=${businessId}`,
              timeMin: from.toISOString(),
              singleEvents: "true",
              maxResults: String(BUSY_PAGE_SIZE),
              fields:
                "nextPageToken,items(id,status,start,end,attendees(responseStatus),extendedProperties(private))",
              ...(pageToken ? { pageToken } : {}),
            },
          },
        );
        for (const event of result.items ?? []) {
          const copyOf = event.extendedProperties?.private?.[COPY_MARK];
          if (!event.id || !copyOf || event.status === "cancelled") continue;
          if (!event.start?.dateTime || !event.end?.dateTime) continue;
          copies.push({
            id: event.id,
            copyOf,
            start: new Date(event.start.dateTime),
            end: new Date(event.end.dateTime),
            withGuest: Boolean(event.attendees?.length),
          });
        }
        pageToken = result.nextPageToken;
        if (!pageToken) break;
      }
      return copies;
    },
  };
}

export type GoogleCalendarApi = ReturnType<typeof createGoogleCalendarApi>;

function meetingRequest() {
  return {
    createRequest: {
      requestId: randomBytes(12).toString("hex"),
      conferenceSolutionKey: { type: "hangoutsMeet" },
    },
  };
}
