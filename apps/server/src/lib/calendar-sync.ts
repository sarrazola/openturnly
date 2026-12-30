import { createHash } from "node:crypto";
import {
  addDays,
  clip,
  EVENT_DETAIL_LABELS,
  EVENT_DETAILS,
  type EventDetail,
  formatPhone,
  formatPrice,
  type Interval,
  questionDetail,
  zonedTimeToInstant,
} from "@openturnly/core";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Db } from "../db/client.ts";
import {
  type Appointment,
  appointments,
  type Business,
  businesses,
  businessMembers,
  type CalendarAccess,
  type CalendarBlockEvent,
  type CalendarConnection,
  type CalendarEvent,
  type CalendarTarget,
  type Customer,
  calendarBlockEvents,
  calendarConnections,
  calendarEvents,
  calendarTargets,
  customers,
  type Location,
  locations,
  resources,
  type TimeBlock,
  timeBlocks,
  users,
} from "../db/schema.ts";
import {
  copyMark,
  createGoogleCalendarApi,
  type GoogleBusyEvent,
  GoogleError,
  type GoogleEvent,
  type GoogleEventInput,
  type GoogleKeptCopy,
  type GrantedTokens,
  PRIMARY_CALENDAR,
  refreshAccessToken,
  revokeToken,
  type SendUpdates,
} from "./google-calendar.ts";
import { decryptSecret, encryptSecret } from "./secrets.ts";

/**
 * Copies appointments into the calendars people connect. Each person connects their own
 * account; for every business they choose, the appointments they should see go there: their
 * own when they take appointments, and for owners and admins the professionals they pick.
 *
 * Where to depends on what they granted (`access`): a calendar named after the business, made
 * in their account, or their main calendar. OpenTurnly is the source of truth either way: what
 * someone changes in a copy isn't brought back. From the main calendar one thing is read, when
 * it's busy, so nobody books a time its owner already has taken (`busyTimes`). Time they block
 * here is copied there too.
 *
 * An online appointment gets its video call from the professional's copy, which also invites
 * the customer; its link is kept on the appointment for the messages and the booking page.
 *
 * Every change is written while the request that made it waits, so the link is there before
 * the confirmation goes out; a copy Google doesn't take is tried again by `sweep()` with
 * backoff. Nothing here outlives the request that started it.
 */

/** Characters an event's description can have: Google takes 8,192. */
const MAX_DESCRIPTION = 8_000;

/** Appointments that keep their copy: the ones that happened or will. */
const SHOWN_STATUSES: Appointment["status"][] = ["confirmed", "no_show"];
/** When a copy Google refused is tried again, by attempt; after the last one it's left. */
const BACKOFF_MINUTES = [1, 5, 15, 60, 180, 720];
/** Appointments `sweep()` brings up to date per round. */
const SWEEP_LIMIT = 25;
/** Appointments copied right away on connecting; the sweep does the rest. */
const INLINE_BACKFILL = 10;
/** On connecting, appointments copied from this long ago on. */
const BACKFILL_PAST_MS = 24 * 60 * 60_000;
/** Copies written or removed at once when a whole calendar changes. */
const PARALLEL = 5;
/** Ids tried for an event whose own was used by one since deleted, before Google picks one. */
const EVENT_ID_TURNS = 5;
/** Busy times are read again after this long; a booking always reads them again. */
const BUSY_TTL_MS = 10_000;
/** How old they can be to stand in when Google doesn't answer. */
const BUSY_STALE_MS = 15 * 60_000;
/** People and periods whose busy times are kept in memory at once. */
const BUSY_CACHE_SIZE = 500;
const DAY_MS = 24 * 60 * 60_000;
/** Refreshed this long before Google's access token expires. */
const TOKEN_MARGIN_MS = 2 * 60_000;

const TEXT = {
  es: { meetingPending: "el enlace llega en un momento", blocked: "Bloqueado" },
  en: { meetingPending: "the link is on its way", blocked: "Blocked" },
} as const;

/** How a person whose calendar is connected works in the business. */
type Watcher = {
  target: CalendarTarget;
  connection: CalendarConnection;
  role: "owner" | "admin" | "professional" | null;
  /** The professional they are, when they take appointments; owners and admins can too. */
  resourceId: string | null;
};

/** Time taken in people's own calendars, by professional (`null`: nobody in particular). */
export type OutsideBusy = ReadonlyMap<string | null, readonly Interval[]>;

type Context = {
  appointment: Appointment;
  business: Business;
  customer: Customer;
  location: Location | null;
  watchers: Watcher[];
};

/** A business someone can see, how they work in it and, if they do, as which professional. */
type Place = {
  businessId: string;
  role: "owner" | "admin" | "professional";
  resourceId: string | null;
};

/** Copies found in a main calendar that nothing here follows, by appointment or block. */
type KeptCopies = Map<string, GoogleKeptCopy>;

type BlockContext = { block: TimeBlock; business: Business; watchers: Watcher[] };

/** The person's calendar this business's copies are in; null when it isn't made yet. */
function calendarOf({ connection, target }: Watcher) {
  return connection.access === "primary" ? PRIMARY_CALENDAR : target.externalCalendarId;
}

/** A few at a time: enough to be quick, not enough for Google to push back. */
async function inBatches<T>(items: readonly T[], run: (item: T) => Promise<unknown>) {
  for (let start = 0; start < items.length; start += PARALLEL) {
    await Promise.all(items.slice(start, start + PARALLEL).map(run));
  }
}

export type CalendarSync = ReturnType<typeof createCalendarSync>;

export function createCalendarSync({ db, config }: { db: Db; config: Config }) {
  const google = config.google;
  const api = createGoogleCalendarApi(config);

  // --- Who sees what ---------------------------------------------------------------------

  const watchersOf = async (businessId: string, targetId?: string): Promise<Watcher[]> => {
    const rows = await db
      .select({
        target: calendarTargets,
        connection: calendarConnections,
        userRole: users.role,
        memberRole: businessMembers.role,
        memberResourceId: businessMembers.resourceId,
      })
      .from(calendarTargets)
      .innerJoin(calendarConnections, eq(calendarConnections.id, calendarTargets.connectionId))
      .innerJoin(users, eq(users.id, calendarConnections.userId))
      .leftJoin(
        businessMembers,
        and(
          eq(businessMembers.businessId, calendarTargets.businessId),
          eq(businessMembers.userId, users.id),
        ),
      )
      .where(
        and(
          eq(calendarTargets.businessId, businessId),
          targetId ? eq(calendarTargets.id, targetId) : undefined,
        ),
      )
      .orderBy(asc(calendarTargets.createdAt));
    return rows.map((row) => ({
      target: row.target,
      connection: row.connection,
      role: row.userRole === "owner" ? "owner" : (row.memberRole ?? null),
      resourceId: row.memberResourceId ?? null,
    }));
  };

  const wants = (watcher: Watcher, appointment: Appointment) => {
    if (watcher.connection.status !== "connected" || !watcher.role) return false;
    if (!SHOWN_STATUSES.includes(appointment.status)) return false;
    // Their own always; owners and admins, also the professionals they pick.
    if (appointment.resourceId !== null && appointment.resourceId === watcher.resourceId) {
      return true;
    }
    if (watcher.role === "professional") return false;
    const chosen = watcher.target.resourceIds;
    return !chosen || (appointment.resourceId !== null && chosen.includes(appointment.resourceId));
  };

  /**
   * Whose copy carries an online appointment's video call: the professional's own, or with
   * nobody assigned (a business without professionals), the first owner or admin connected.
   */
  const hostOf = (watchers: Watcher[], appointment: Appointment) => {
    if (appointment.mode !== "online") return null;
    const able = watchers.filter((watcher) => wants(watcher, appointment));
    if (appointment.resourceId) {
      return able.find((watcher) => watcher.resourceId === appointment.resourceId) ?? null;
    }
    return able.find((watcher) => watcher.role === "owner" || watcher.role === "admin") ?? null;
  };

  /** A block goes to whoever's time it is; one for the whole business, to everyone. */
  const wantsBlock = (watcher: Watcher, block: TimeBlock) =>
    watcher.connection.status === "connected" &&
    watcher.role !== null &&
    block.removedAt === null &&
    (block.resourceId === null || block.resourceId === watcher.resourceId);

  // --- Busy times read a moment ago -------------------------------------------------------

  const busyCache = new Map<string, { at: number; events: GoogleBusyEvent[] }>();

  /** Something changed in someone's calendar: what was read from it isn't so any more. */
  const forgetBusy = (connectionId: string) => {
    for (const key of busyCache.keys()) {
      if (key.startsWith(`${connectionId}|`)) busyCache.delete(key);
    }
  };

  // --- Tokens ----------------------------------------------------------------------------

  const markDisconnected = async (connectionId: string, reason: string) => {
    await db
      .update(calendarConnections)
      .set({ status: "disconnected", lastError: reason })
      .where(eq(calendarConnections.id, connectionId));
  };

  const accessToken = async (connection: CalendarConnection, now = Date.now()) => {
    if (!google) throw new GoogleError(503, "not_configured", "Google isn't set up");
    if (
      connection.encryptedAccessToken &&
      connection.accessTokenExpiresAt &&
      connection.accessTokenExpiresAt.getTime() > now + TOKEN_MARGIN_MS
    ) {
      return decryptSecret(config.secret, connection.encryptedAccessToken);
    }
    try {
      const fresh = await refreshAccessToken(
        config,
        google,
        decryptSecret(config.secret, connection.encryptedRefreshToken),
        now,
      );
      const encrypted = encryptSecret(config.secret, fresh.accessToken);
      await db
        .update(calendarConnections)
        .set({ encryptedAccessToken: encrypted, accessTokenExpiresAt: fresh.expiresAt })
        .where(eq(calendarConnections.id, connection.id));
      connection.encryptedAccessToken = encrypted;
      connection.accessTokenExpiresAt = fresh.expiresAt;
      return fresh.accessToken;
    } catch (error) {
      if (error instanceof GoogleError && error.revoked) {
        await markDisconnected(connection.id, "revoked");
        connection.status = "disconnected";
      }
      throw error;
    }
  };

  // --- The calendar and its events -------------------------------------------------------

  /** The business's calendar in the person's account, created or renamed as needed. */
  const ensureCalendar = async (watcher: Watcher, business: Business, token: string) => {
    if (watcher.connection.access === "primary") return PRIMARY_CALENDAR;
    const { target } = watcher;
    if (target.externalCalendarId && target.calendarName === business.name) {
      return target.externalCalendarId;
    }
    if (target.externalCalendarId) {
      try {
        await api.updateCalendar(token, target.externalCalendarId, {
          summary: business.name,
          timeZone: business.timezone,
        });
        await db
          .update(calendarTargets)
          .set({ calendarName: business.name })
          .where(eq(calendarTargets.id, target.id));
        target.calendarName = business.name;
        return target.externalCalendarId;
      } catch (error) {
        if (!(error instanceof GoogleError && error.gone)) throw error;
        await forgetCalendar(target);
      }
    }
    const calendarId = await api.createCalendar(token, {
      summary: business.name,
      timeZone: business.timezone,
    });
    await db
      .update(calendarTargets)
      .set({ externalCalendarId: calendarId, calendarName: business.name })
      .where(eq(calendarTargets.id, target.id));
    target.externalCalendarId = calendarId;
    target.calendarName = business.name;
    return calendarId;
  };

  /** The person deleted the calendar in Google: it's made again, with every copy in it. */
  const forgetCalendar = async (target: CalendarTarget) => {
    await db
      .update(calendarTargets)
      .set({ externalCalendarId: null, calendarName: null })
      .where(eq(calendarTargets.id, target.id));
    await db
      .update(calendarEvents)
      .set({ externalEventId: null, syncedHash: null, dueAt: new Date(), attempts: 0 })
      .where(eq(calendarEvents.targetId, target.id));
    await db
      .update(calendarBlockEvents)
      .set({ externalEventId: null, dueAt: new Date(), attempts: 0 })
      .where(eq(calendarBlockEvents.targetId, target.id));
    target.externalCalendarId = null;
    target.calendarName = null;
  };

  const eventFor = (
    context: Context,
    watcher: Watcher,
    hosting: boolean,
    /** Someone's calendar makes the call; without one, no link is coming. */
    hosted: boolean,
  ): GoogleEventInput => {
    const { appointment, business, customer, location } = context;
    const locale = business.locale === "en" ? "en" : "es";
    const name = `${customer.firstName} ${customer.lastName}`.trim();
    const someoneElses =
      appointment.resourceName && appointment.resourceId !== watcher.resourceId
        ? ` (${appointment.resourceName})`
        : "";
    const place = [
      location?.name === business.name ? null : location?.name,
      location?.address ?? business.address,
    ]
      .filter(Boolean)
      .join(", ");
    const online = appointment.mode === "online";
    const { hidden, labels } = business.eventDetails;
    const details: Record<EventDetail, string | null | undefined> = {
      // In the main calendar, nothing else says which business it's from.
      business: watcher.connection.access === "primary" ? business.name : null,
      customer: name,
      phone: customer.phone && formatPhone(customer.phone),
      email: customer.email,
      service: appointment.serviceName,
      professional: appointment.resourceName,
      location: online ? null : place,
      // The call's own copy shows the call itself; the others carry its link.
      meeting:
        online && !hosting
          ? (appointment.meetingUrl ?? (hosted ? TEXT[locale].meetingPending : null))
          : null,
      // Nothing about money on a free service.
      price: appointment.priceAmount
        ? formatPrice(appointment.priceAmount - appointment.discountAmount, business.currency)
        : null,
      code: appointment.code,
      // The customer sees what the copy they're invited to says: nothing of the admin's.
      agenda: hosting ? null : `${config.appUrl}/admin/${business.shortId}`,
    };
    const line = (key: string, label: string, value: string | null | undefined) =>
      value && !hidden.includes(key) ? `${labels[key] ?? label}: ${value}` : null;
    const detail = (key: EventDetail) => line(key, EVENT_DETAIL_LABELS[locale][key], details[key]);
    const describe = (room: number) =>
      [
        ...EVENT_DETAILS.filter((key) => key !== "agenda").map(detail),
        ...appointment.answers.map(({ id, label, value }) =>
          line(questionDetail(id), label, clip(value, room)),
        ),
        detail("agenda"),
      ]
        .filter(Boolean)
        .join("\n");
    // Google refuses longer ones: long answers share what the rest leaves. They're whole in
    // the appointment.
    let description = describe(Number.POSITIVE_INFINITY);
    if (description.length > MAX_DESCRIPTION) {
      const rest = describe(1).length;
      description = describe(Math.floor((MAX_DESCRIPTION - rest) / appointment.answers.length));
    }
    // A main calendar mixes businesses, and the customer invited knows it by its name; the
    // calendar of one business already says which it is.
    const title =
      watcher.connection.access === "primary"
        ? `${business.name} · ${name}`
        : `${name} · ${appointment.serviceName}`;
    return {
      // Booked through a booking link: its name leads, so the agenda shows where it came from.
      summary: `${appointment.bookingLinkName ? `${appointment.bookingLinkName}: ` : ""}${title}${someoneElses}`,
      description,
      location: online ? (hosting ? "" : (appointment.meetingUrl ?? "")) : place,
      start: { dateTime: appointment.startsAt.toISOString(), timeZone: business.timezone },
      end: { dateTime: appointment.endsAt.toISOString(), timeZone: business.timezone },
      ...(hosting && customer.email
        ? { attendees: [{ email: customer.email, displayName: name }] }
        : {}),
      extendedProperties: copyMark(business.id, appointment.id),
    };
  };

  const fingerprint = (event: GoogleEventInput) =>
    `${event.start.dateTime}|${event.end.dateTime}|${createHash("sha256").update(JSON.stringify(event)).digest("base64url")}`;

  const sameTimes = (a: string | null, b: string) =>
    a !== null && a.split("|").slice(0, 2).join("|") === b.split("|").slice(0, 2).join("|");

  // --- Writing one copy ------------------------------------------------------------------

  const working = new Map<string, Promise<void>>();

  /** One at a time per appointment or block: a change waits for the sweep to finish with it. */
  const oneAtATime = async (id: string, work: () => Promise<void>) => {
    const turn = (working.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    working.set(id, turn);
    try {
      await turn;
    } finally {
      if (working.get(id) === turn) working.delete(id);
    }
  };

  /** A copy's id in Google, always the same one: characters 0-9 and a-v are the ones it takes. */
  const eventIdOf = (copyId: string, turn: number) =>
    createHash("sha256").update(`${copyId}:${turn}`).digest("hex");

  /**
   * Writes a copy's event only once, even when another server is at it too or Google took it
   * before but its answer never came: then `found` says it was already there, as it is.
   */
  const insertOnce = async (
    token: string,
    calendarId: string,
    copyId: string,
    event: GoogleEventInput,
    options: { meeting: boolean; sendUpdates: SendUpdates },
  ): Promise<{ event: GoogleEvent; found: boolean }> => {
    for (let turn = 0; turn < EVENT_ID_TURNS; turn++) {
      const id = eventIdOf(copyId, turn);
      try {
        return {
          event: await api.insertEvent(token, calendarId, { ...event, id }, options),
          found: false,
        };
      } catch (error) {
        if (!(error instanceof GoogleError && error.status === 409)) throw error;
      }
      const current = await api.getEvent(token, calendarId, id);
      if (current.status !== "cancelled") return { event: current, found: true };
      // Deleted in Google: its id can't be used again.
    }
    return { event: await api.insertEvent(token, calendarId, event, options), found: false };
  };

  const loadContext = async (appointmentId: string): Promise<Context | null> => {
    const [row] = await db
      .select({
        appointment: appointments,
        business: businesses,
        customer: customers,
        location: locations,
      })
      .from(appointments)
      .innerJoin(businesses, eq(businesses.id, appointments.businessId))
      .innerJoin(customers, eq(customers.id, appointments.customerId))
      .leftJoin(locations, eq(locations.id, appointments.locationId))
      .where(eq(appointments.id, appointmentId));
    if (!row) return null;
    return { ...row, watchers: await watchersOf(row.business.id) };
  };

  const settle = async (row: CalendarEvent, changes: Partial<CalendarEvent>) => {
    await db
      .update(calendarEvents)
      .set({ dueAt: null, attempts: 0, lastError: null, ...changes })
      .where(eq(calendarEvents.id, row.id));
  };

  const failed = async (row: CalendarEvent, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const revoked = error instanceof GoogleError && error.revoked;
    const attempts = row.attempts + 1;
    const wait = BACKOFF_MINUTES[attempts - 1];
    await db
      .update(calendarEvents)
      .set({
        attempts,
        lastError: message.slice(0, 500),
        // Without access it waits for the person to connect again, which retries it all.
        dueAt: revoked || wait === undefined ? null : new Date(Date.now() + wait * 60_000),
      })
      .where(eq(calendarEvents.id, row.id));
    if (!revoked) console.error("calendar: could not write a copy", row.id, message);
  };

  const removeCopy = async (row: CalendarEvent, watcher: Watcher | undefined) => {
    const calendarId = watcher ? calendarOf(watcher) : null;
    if (row.externalEventId && watcher?.connection.status === "connected" && calendarId) {
      try {
        const token = await accessToken(watcher.connection);
        await api.deleteEvent(
          token,
          calendarId,
          row.externalEventId,
          row.withGuest ? "all" : "none",
        );
        forgetBusy(watcher.connection.id);
      } catch (error) {
        if (!(error instanceof GoogleError && (error.gone || error.revoked))) throw error;
      }
    }
    await db.delete(calendarEvents).where(eq(calendarEvents.id, row.id));
  };

  const writeCopy = async (
    row: CalendarEvent,
    watcher: Watcher,
    context: Context,
    hosting: boolean,
    hosted: boolean,
  ) => {
    const token = await accessToken(watcher.connection);
    let calendarId = await ensureCalendar(watcher, context.business, token);
    const event = eventFor(context, watcher, hosting, hosted);
    const hash = fingerprint(event);
    const withGuest = Boolean(event.attendees);
    // Asks for the call while the appointment has none yet, unless this copy already got one
    // that wasn't ready when it was written.
    let meeting = hosting && !context.appointment.meetingUrl;
    if (meeting && row.externalEventId) {
      try {
        const current = await api.getEvent(token, calendarId, row.externalEventId);
        if (current.hangoutLink) {
          meeting = false;
          await keepLink(context, hosting, current);
        }
      } catch (error) {
        if (!(error instanceof GoogleError && error.gone)) throw error;
      }
    }
    if (row.externalEventId && row.syncedHash === hash && !meeting) {
      await settle(row, {});
      return;
    }
    let result: GoogleEvent | null = null;
    if (row.externalEventId) {
      try {
        result = await api.patchEvent(token, calendarId, row.externalEventId, event, {
          meeting,
          // The customer hears about a new time, not about a reworded description.
          sendUpdates: withGuest && !sameTimes(row.syncedHash, hash) ? "all" : "none",
        });
      } catch (error) {
        // Deleted in Google: it's written again below.
        if (!(error instanceof GoogleError && error.gone)) throw error;
      }
    }
    if (!result) {
      const insert = () =>
        insertOnce(token, calendarId, row.id, event, {
          meeting,
          sendUpdates: withGuest ? "all" : "none",
        });
      let written: Awaited<ReturnType<typeof insert>>;
      try {
        written = await insert();
      } catch (error) {
        // The main calendar can't be gone, and there's no making another one.
        if (!(error instanceof GoogleError && error.gone) || calendarId === PRIMARY_CALENDAR) {
          throw error;
        }
        await forgetCalendar(watcher.target);
        calendarId = await ensureCalendar(watcher, context.business, token);
        written = await insert();
      }
      result = written.event;
      if (written.found) {
        forgetBusy(watcher.connection.id);
        await keepLink(context, hosting, result);
        // What it says may be older or newer than what's here: the next sweep, with everything
        // read again, brings it up to date. The customer hears about it only if its time changed.
        const { start, end } = result;
        await settle(row, {
          externalEventId: result.id,
          syncedHash:
            start?.dateTime && end?.dateTime
              ? `${new Date(start.dateTime).toISOString()}|${new Date(end.dateTime).toISOString()}|`
              : null,
          withGuest: Boolean(result.attendees?.length),
          dueAt: new Date(),
        });
        return;
      }
    }

    forgetBusy(watcher.connection.id);
    await keepLink(context, hosting, result);
    // Google answered without the call ready: it's looked up again later, with backoff.
    const wait = BACKOFF_MINUTES[row.attempts];
    const missingCall = hosting && !context.appointment.meetingUrl && wait !== undefined;
    await settle(row, {
      externalEventId: result.id,
      syncedHash: hash,
      withGuest,
      ...(missingCall
        ? { dueAt: new Date(Date.now() + wait * 60_000), attempts: row.attempts + 1 }
        : {}),
    });
  };

  /** The call's link, kept on the appointment for messages and the booking page. */
  const keepLink = async (
    context: Context,
    hosting: boolean,
    result: { hangoutLink?: string } | null,
  ) => {
    const link = result?.hangoutLink;
    if (!hosting || !link || link === context.appointment.meetingUrl) return;
    await db
      .update(appointments)
      .set({ meetingUrl: link })
      .where(eq(appointments.id, context.appointment.id));
    context.appointment.meetingUrl = link;
  };

  /** Brings every pending copy of one appointment up to date, the call's copy first. */
  const syncAppointment = (appointmentId: string, onlyDue: boolean, now = Date.now()) =>
    oneAtATime(appointmentId, () => syncCopies(appointmentId, onlyDue, now));

  const syncCopies = async (appointmentId: string, onlyDue: boolean, now: number) => {
    const context = await loadContext(appointmentId);
    if (!context) return;
    const rows = await db
      .select()
      .from(calendarEvents)
      .where(eq(calendarEvents.appointmentId, appointmentId));
    const pending = rows.filter((row) => !onlyDue || (row.dueAt && row.dueAt.getTime() <= now));
    if (pending.length === 0) return;
    const host = hostOf(context.watchers, context.appointment);
    const byTarget = new Map(context.watchers.map((watcher) => [watcher.target.id, watcher]));

    const sync = async (row: CalendarEvent) => {
      const watcher = byTarget.get(row.targetId);
      try {
        if (!watcher || !wants(watcher, context.appointment)) await removeCopy(row, watcher);
        else await writeCopy(row, watcher, context, watcher === host, host !== null);
      } catch (error) {
        await failed(row, error);
      }
    };

    const hostRow = host ? pending.find((row) => row.targetId === host.target.id) : undefined;
    let others = pending.filter((row) => row !== hostRow);
    if (hostRow) {
      const before = context.appointment.meetingUrl;
      await sync(hostRow);
      // A new link: every other copy shows it, whether it was due or not.
      if (context.appointment.meetingUrl !== before) {
        others = await db
          .select()
          .from(calendarEvents)
          .where(
            and(eq(calendarEvents.appointmentId, appointmentId), ne(calendarEvents.id, hostRow.id)),
          );
      }
    }
    await Promise.all(others.map(sync));
  };

  /** Which copies an appointment should have, and which it shouldn't anymore. */
  const plan = async (appointmentId: string) => {
    const context = await loadContext(appointmentId);
    if (!context) return false;
    const now = new Date();
    const wanted = context.watchers.filter((watcher) => wants(watcher, context.appointment));
    if (wanted.length > 0) {
      await db
        .insert(calendarEvents)
        .values(
          wanted.map((watcher) => ({ targetId: watcher.target.id, appointmentId, dueAt: now })),
        )
        .onConflictDoUpdate({
          target: [calendarEvents.targetId, calendarEvents.appointmentId],
          set: { dueAt: now, attempts: 0 },
        });
    }
    const updated = await db
      .update(calendarEvents)
      .set({ dueAt: now, attempts: 0 })
      .where(eq(calendarEvents.appointmentId, appointmentId))
      .returning({ id: calendarEvents.id });
    return updated.length > 0;
  };

  // --- Blocked time ----------------------------------------------------------------------

  const loadBlock = async (blockId: string): Promise<BlockContext | null> => {
    const [row] = await db
      .select({ block: timeBlocks, business: businesses })
      .from(timeBlocks)
      .innerJoin(businesses, eq(businesses.id, timeBlocks.businessId))
      .where(eq(timeBlocks.id, blockId));
    return row ? { ...row, watchers: await watchersOf(row.business.id) } : null;
  };

  const writeBlock = async (row: CalendarBlockEvent, watcher: Watcher, context: BlockContext) => {
    // Blocks don't change once made: a copy that exists is right.
    let externalEventId = row.externalEventId;
    if (!externalEventId) {
      const { block, business } = context;
      const token = await accessToken(watcher.connection);
      const event: GoogleEventInput = {
        summary: block.reason || TEXT[business.locale === "en" ? "en" : "es"].blocked,
        description: business.name,
        location: "",
        start: { dateTime: block.startsAt.toISOString(), timeZone: business.timezone },
        end: { dateTime: block.endsAt.toISOString(), timeZone: business.timezone },
        extendedProperties: copyMark(business.id, block.id),
      };
      const insert = async () =>
        insertOnce(token, await ensureCalendar(watcher, business, token), row.id, event, {
          meeting: false,
          sendUpdates: "none",
        });
      try {
        externalEventId = (await insert()).event.id;
      } catch (error) {
        if (
          !(error instanceof GoogleError && error.gone) ||
          watcher.connection.access === "primary"
        ) {
          throw error;
        }
        await forgetCalendar(watcher.target);
        externalEventId = (await insert()).event.id;
      }
    }
    await db
      .update(calendarBlockEvents)
      .set({ externalEventId, dueAt: null, attempts: 0 })
      .where(eq(calendarBlockEvents.id, row.id));
  };

  const removeBlockCopy = async (row: CalendarBlockEvent, watcher: Watcher | undefined) => {
    const calendarId = watcher ? calendarOf(watcher) : null;
    if (row.externalEventId && watcher?.connection.status === "connected" && calendarId) {
      try {
        const token = await accessToken(watcher.connection);
        await api.deleteEvent(token, calendarId, row.externalEventId, "none");
        forgetBusy(watcher.connection.id);
      } catch (error) {
        if (!(error instanceof GoogleError && (error.gone || error.revoked))) throw error;
      }
    }
    await db.delete(calendarBlockEvents).where(eq(calendarBlockEvents.id, row.id));
  };

  /** Writes or removes a block's copies that are due, and forgets a removed block without any. */
  const syncBlock = (blockId: string, now = Date.now()) =>
    oneAtATime(blockId, () => syncBlockCopies(blockId, now));

  const syncBlockCopies = async (blockId: string, now: number) => {
    const context = await loadBlock(blockId);
    if (!context) return;
    const rows = await db
      .select()
      .from(calendarBlockEvents)
      .where(
        and(
          eq(calendarBlockEvents.blockId, blockId),
          lte(calendarBlockEvents.dueAt, new Date(now)),
        ),
      );
    for (const row of rows) {
      const watcher = context.watchers.find((item) => item.target.id === row.targetId);
      try {
        if (watcher && wantsBlock(watcher, context.block)) await writeBlock(row, watcher, context);
        else await removeBlockCopy(row, watcher);
      } catch (error) {
        const wait = BACKOFF_MINUTES[row.attempts];
        const revoked = error instanceof GoogleError && error.revoked;
        await db
          .update(calendarBlockEvents)
          .set({
            attempts: row.attempts + 1,
            dueAt: revoked || wait === undefined ? null : new Date(Date.now() + wait * 60_000),
          })
          .where(eq(calendarBlockEvents.id, row.id));
        if (!revoked) console.error("calendar: could not copy a time block", row.id, error);
      }
    }
    if (!context.block.removedAt) return;
    const [left] = await db
      .select({ id: calendarBlockEvents.id })
      .from(calendarBlockEvents)
      .where(eq(calendarBlockEvents.blockId, blockId))
      .limit(1);
    if (!left) await db.delete(timeBlocks).where(eq(timeBlocks.id, blockId));
  };

  /** Lines up one person's calendar for a business with its blocked time from now on. */
  const refreshBlocks = async (watcher: Watcher, kept: KeptCopies) => {
    const now = new Date();
    const upcoming = await db
      .select()
      .from(timeBlocks)
      .where(and(eq(timeBlocks.businessId, watcher.target.businessId), gt(timeBlocks.endsAt, now)));
    const wanted = upcoming.filter((block) => wantsBlock(watcher, block));
    if (wanted.length > 0) {
      await db
        .insert(calendarBlockEvents)
        .values(
          wanted.map((block) => ({ targetId: watcher.target.id, blockId: block.id, dueAt: now })),
        )
        .onConflictDoNothing();
      await inBatches(wanted, async (block) => {
        const copy = kept.get(block.id);
        if (!copy) return;
        const [found] = await db
          .update(calendarBlockEvents)
          .set({ externalEventId: copy.id })
          .where(
            and(
              eq(calendarBlockEvents.targetId, watcher.target.id),
              eq(calendarBlockEvents.blockId, block.id),
              isNull(calendarBlockEvents.externalEventId),
            ),
          )
          .returning({ id: calendarBlockEvents.id });
        if (found) kept.delete(block.id);
      });
    }
    const rows = await db
      .update(calendarBlockEvents)
      .set({ dueAt: now, attempts: 0 })
      .where(eq(calendarBlockEvents.targetId, watcher.target.id))
      .returning({ blockId: calendarBlockEvents.blockId });
    for (const row of rows.slice(0, INLINE_BACKFILL)) await syncBlock(row.blockId);
  };

  // --- Copies left behind ----------------------------------------------------------------

  /**
   * What's still in someone's main calendar from before they disconnected, by appointment or
   * block. Copies in use, theirs or of someone else with the same Google account, aren't in it.
   */
  const keptCopies = async ({ connection, target }: Watcher): Promise<KeptCopies> => {
    const kept: KeptCopies = new Map();
    if (connection.access !== "primary" || connection.status !== "connected") return kept;
    try {
      const copies = await api.listCopies(
        await accessToken(connection),
        target.businessId,
        new Date(Date.now() - BACKFILL_PAST_MS),
      );
      if (copies.length === 0) return kept;
      const ids = copies.map((copy) => copy.id);
      const [events, blocks] = await Promise.all([
        db
          .select({ eventId: calendarEvents.externalEventId })
          .from(calendarEvents)
          .where(inArray(calendarEvents.externalEventId, ids)),
        db
          .select({ eventId: calendarBlockEvents.externalEventId })
          .from(calendarBlockEvents)
          .where(inArray(calendarBlockEvents.externalEventId, ids)),
      ]);
      const inUse = new Set([...events, ...blocks].map(({ eventId }) => eventId));
      for (const copy of copies) if (!inUse.has(copy.id)) kept.set(copy.copyOf, copy);
    } catch (error) {
      console.error("calendar: could not look for earlier copies", target.id, error);
    }
    return kept;
  };

  /** Takes out the ones nobody expects any more: cancelled, or now another professional's. */
  const removeKept = async ({ connection }: Watcher, kept: KeptCopies) => {
    const upcoming = [...kept.values()].filter((copy) => copy.end.getTime() > Date.now());
    if (upcoming.length === 0) return;
    const token = await accessToken(connection);
    await inBatches(upcoming, async (copy) => {
      try {
        await api.deleteEvent(token, PRIMARY_CALENDAR, copy.id, copy.withGuest ? "all" : "none");
      } catch (error) {
        if (!(error instanceof GoogleError && error.gone)) {
          console.error("calendar: could not delete an earlier copy", copy.id, error);
        }
      }
    });
    forgetBusy(connection.id);
  };

  // --- When people are busy --------------------------------------------------------------

  /** What takes time in someone's main calendar, from Google or from a moment ago. */
  const busyEvents = async (
    connection: CalendarConnection,
    from: Date,
    to: Date,
    fresh: boolean,
  ): Promise<GoogleBusyEvent[]> => {
    const key = `${connection.id}|${from.getTime()}|${to.getTime()}`;
    const cached = busyCache.get(key);
    const age = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY;
    if (cached && !fresh && age < BUSY_TTL_MS) return cached.events;
    try {
      const events = await api.listBusy(await accessToken(connection), from, to);
      // Someone who just lost a time to it sees the free ones as they are now.
      if (fresh) forgetBusy(connection.id);
      busyCache.delete(key);
      busyCache.set(key, { at: Date.now(), events });
      for (const oldest of busyCache.keys()) {
        if (busyCache.size <= BUSY_CACHE_SIZE) break;
        busyCache.delete(oldest);
      }
      return events;
    } catch (error) {
      // The business keeps taking bookings when Google is down.
      console.error("calendar: could not read busy times", connection.id, error);
      return cached && age < BUSY_STALE_MS ? cached.events : [];
    }
  };

  /**
   * Of some events in people's calendars, the copies written here that shouldn't take their
   * time: this business's own (its appointments and blocks already count, margins included) and
   * other people's appointments an owner or admin follows. What someone has in another business
   * does take their time.
   */
  const ownCopies = async (businessId: string, eventIds: string[]) => {
    const skip = new Set<string>();
    if (eventIds.length === 0) return skip;
    const copies = await db
      .select({
        eventId: calendarEvents.externalEventId,
        businessId: calendarTargets.businessId,
        resourceId: appointments.resourceId,
        ownResourceId: businessMembers.resourceId,
      })
      .from(calendarEvents)
      .innerJoin(calendarTargets, eq(calendarTargets.id, calendarEvents.targetId))
      .innerJoin(calendarConnections, eq(calendarConnections.id, calendarTargets.connectionId))
      .innerJoin(appointments, eq(appointments.id, calendarEvents.appointmentId))
      .leftJoin(
        businessMembers,
        and(
          eq(businessMembers.businessId, calendarTargets.businessId),
          eq(businessMembers.userId, calendarConnections.userId),
        ),
      )
      .where(inArray(calendarEvents.externalEventId, eventIds));
    for (const copy of copies) {
      const someoneElses = copy.resourceId !== null && copy.resourceId !== copy.ownResourceId;
      if (copy.eventId && (copy.businessId === businessId || someoneElses)) skip.add(copy.eventId);
    }
    const blocks = await db
      .select({ eventId: calendarBlockEvents.externalEventId })
      .from(calendarBlockEvents)
      .innerJoin(calendarTargets, eq(calendarTargets.id, calendarBlockEvents.targetId))
      .where(
        and(
          inArray(calendarBlockEvents.externalEventId, eventIds),
          eq(calendarTargets.businessId, businessId),
        ),
      );
    for (const { eventId } of blocks) if (eventId) skip.add(eventId);
    return skip;
  };

  const hasTeam = async (businessId: string) => {
    const [someone] = await db
      .select({ id: resources.id })
      .from(resources)
      .where(and(eq(resources.businessId, businessId), eq(resources.active, true)))
      .limit(1);
    return Boolean(someone);
  };

  /** Lines up one person's calendar for a business with its appointments from now on. */
  const refreshTarget = async (target: CalendarTarget) => {
    const [watcher] = await watchersOf(target.businessId, target.id);
    if (!watcher) return;
    const kept = await keptCopies(watcher);
    const now = new Date();
    const upcoming = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.businessId, target.businessId),
          inArray(appointments.status, SHOWN_STATUSES),
          gt(appointments.endsAt, new Date(now.getTime() - BACKFILL_PAST_MS)),
        ),
      );
    const wanted = upcoming.filter((appointment) => wants(watcher, appointment));
    if (wanted.length > 0) {
      await db
        .insert(calendarEvents)
        .values(
          wanted.map((appointment) => ({
            targetId: target.id,
            appointmentId: appointment.id,
            dueAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [calendarEvents.targetId, calendarEvents.appointmentId],
          set: { dueAt: now, attempts: 0 },
        });
      await inBatches(wanted, async (appointment) => {
        const copy = kept.get(appointment.id);
        if (!copy) return;
        const [found] = await db
          .update(calendarEvents)
          .set({
            externalEventId: copy.id,
            // Only its times are known, so it's written again, and the customer hears about it
            // only if they changed.
            syncedHash: `${copy.start.toISOString()}|${copy.end.toISOString()}|`,
            withGuest: copy.withGuest,
          })
          .where(
            and(
              eq(calendarEvents.targetId, target.id),
              eq(calendarEvents.appointmentId, appointment.id),
              isNull(calendarEvents.externalEventId),
            ),
          )
          .returning({ id: calendarEvents.id });
        if (found) kept.delete(appointment.id);
      });
    }
    // Copies it shouldn't have anymore (another professional chosen, for example).
    await db
      .update(calendarEvents)
      .set({ dueAt: now, attempts: 0 })
      .where(eq(calendarEvents.targetId, target.id));
    const first = await db
      .selectDistinct({ appointmentId: calendarEvents.appointmentId, dueAt: calendarEvents.dueAt })
      .from(calendarEvents)
      .where(eq(calendarEvents.targetId, target.id))
      .orderBy(asc(calendarEvents.dueAt))
      .limit(INLINE_BACKFILL);
    for (const row of first) await syncAppointment(row.appointmentId, true);
    await refreshBlocks(watcher, kept);
    await removeKept(watcher, kept);
  };

  /** Takes what's still to come out of a main calendar; the past stays, as in any calendar. */
  const removeUpcoming = async (targetId: string, token: string) => {
    const now = new Date();
    const copies = await db
      .select({ eventId: calendarEvents.externalEventId })
      .from(calendarEvents)
      .innerJoin(appointments, eq(appointments.id, calendarEvents.appointmentId))
      .where(and(eq(calendarEvents.targetId, targetId), gt(appointments.endsAt, now)));
    const blocks = await db
      .select({ eventId: calendarBlockEvents.externalEventId })
      .from(calendarBlockEvents)
      .innerJoin(timeBlocks, eq(timeBlocks.id, calendarBlockEvents.blockId))
      .where(and(eq(calendarBlockEvents.targetId, targetId), gt(timeBlocks.endsAt, now)));
    await inBatches([...copies, ...blocks], async ({ eventId }) => {
      if (!eventId) return;
      try {
        await api.deleteEvent(token, PRIMARY_CALENDAR, eventId, "none");
      } catch (error) {
        if (!(error instanceof GoogleError && error.gone)) {
          console.error("calendar: could not delete a copy", eventId, error);
        }
      }
    });
  };

  /** Takes the business out of the person's account, when it's still reachable. */
  const dropTarget = async (watcher: Watcher, { deleteCalendar }: { deleteCalendar: boolean }) => {
    const calendarId = calendarOf(watcher);
    if (deleteCalendar && calendarId && watcher.connection.status === "connected") {
      try {
        const token = await accessToken(watcher.connection);
        if (calendarId === PRIMARY_CALENDAR) await removeUpcoming(watcher.target.id, token);
        else await api.deleteCalendar(token, calendarId);
      } catch (error) {
        if (!(error instanceof GoogleError && (error.gone || error.revoked))) {
          console.error("calendar: could not delete a calendar", watcher.target.id, error);
        }
      }
    }
    await db.delete(calendarTargets).where(eq(calendarTargets.id, watcher.target.id));
  };

  /** The businesses a person can see, and how they work in each. */
  const reachOf = async (userId: string): Promise<Place[]> => {
    const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
    if (!user) return [];
    if (user.role === "owner") {
      const all = await db
        .select({ id: businesses.id, resourceId: businessMembers.resourceId })
        .from(businesses)
        .leftJoin(
          businessMembers,
          and(eq(businessMembers.businessId, businesses.id), eq(businessMembers.userId, userId)),
        );
      return all.map((business) => ({
        businessId: business.id,
        role: "owner" as const,
        resourceId: business.resourceId,
      }));
    }
    return db
      .select({
        businessId: businessMembers.businessId,
        role: businessMembers.role,
        resourceId: businessMembers.resourceId,
      })
      .from(businessMembers)
      .where(eq(businessMembers.userId, userId));
  };

  const connectionOf = async (userId: string) => {
    const [connection] = await db
      .select()
      .from(calendarConnections)
      .where(
        and(eq(calendarConnections.userId, userId), eq(calendarConnections.provider, "google")),
      );
    return connection ?? null;
  };

  const targetsOf = (connectionId: string) =>
    db.select().from(calendarTargets).where(eq(calendarTargets.connectionId, connectionId));

  /** Whose appointments someone gets until they choose: with a profile of their own, theirs. */
  const defaultChoice = (place: { role: Watcher["role"]; resourceId: string | null }) =>
    place.role !== "professional" && place.resourceId ? [] : null;

  /** Starts a connection's copies over: where they were isn't within reach any more. */
  const forgetCopies = async (connectionId: string) => {
    await db
      .update(calendarTargets)
      .set({ externalCalendarId: null, calendarName: null })
      .where(eq(calendarTargets.connectionId, connectionId));
    const targetIds = (await targetsOf(connectionId)).map((target) => target.id);
    if (targetIds.length === 0) return;
    await db
      .update(calendarEvents)
      .set({ externalEventId: null, syncedHash: null, withGuest: false })
      .where(inArray(calendarEvents.targetId, targetIds));
    await db
      .update(calendarBlockEvents)
      .set({ externalEventId: null })
      .where(inArray(calendarBlockEvents.targetId, targetIds));
  };

  /**
   * Someone who had a calendar per business connected their main one: what's still to come
   * moves there, with its call and its guest, so customers keep the same invitation. The old
   * calendars stay, with the past in them, for the person to delete.
   */
  const moveToPrimary = async (connectionId: string, token: string) => {
    const now = new Date();
    const reach = await db
      .select({
        target: calendarTargets,
        resourceId: businessMembers.resourceId,
        role: users.role,
        memberRole: businessMembers.role,
      })
      .from(calendarTargets)
      .innerJoin(calendarConnections, eq(calendarConnections.id, calendarTargets.connectionId))
      .innerJoin(users, eq(users.id, calendarConnections.userId))
      .leftJoin(
        businessMembers,
        and(
          eq(businessMembers.businessId, calendarTargets.businessId),
          eq(businessMembers.userId, calendarConnections.userId),
        ),
      )
      .where(eq(calendarTargets.connectionId, connectionId));
    for (const { target, ...place } of reach) {
      const rows = await db
        .select({ copy: calendarEvents, endsAt: appointments.endsAt })
        .from(calendarEvents)
        .innerJoin(appointments, eq(appointments.id, calendarEvents.appointmentId))
        .where(eq(calendarEvents.targetId, target.id));
      const calendarId = target.externalCalendarId;
      await inBatches(rows, async ({ copy, endsAt }) => {
        if (endsAt <= now) {
          await db.delete(calendarEvents).where(eq(calendarEvents.id, copy.id));
          return;
        }
        if (!copy.externalEventId || !calendarId) return;
        try {
          const moved = await api.moveEvent(
            token,
            calendarId,
            copy.externalEventId,
            PRIMARY_CALENDAR,
          );
          await db
            .update(calendarEvents)
            .set({ externalEventId: moved.id })
            .where(eq(calendarEvents.id, copy.id));
        } catch (error) {
          console.error("calendar: could not move a copy", copy.id, error);
          // Written again from scratch; the call was part of the event, so it's a new one.
          await api.deleteEvent(token, calendarId, copy.externalEventId, "none").catch(() => {});
          await db
            .update(calendarEvents)
            .set({ externalEventId: null, syncedHash: null, withGuest: false })
            .where(eq(calendarEvents.id, copy.id));
          if (copy.withGuest) {
            await db
              .update(appointments)
              .set({ meetingUrl: null })
              .where(eq(appointments.id, copy.appointmentId));
          }
        }
      });
      const blocks = await db
        .select()
        .from(calendarBlockEvents)
        .where(eq(calendarBlockEvents.targetId, target.id));
      await inBatches(blocks, async (copy) => {
        if (copy.externalEventId && calendarId) {
          await api.deleteEvent(token, calendarId, copy.externalEventId, "none").catch(() => {});
        }
        await db.delete(calendarBlockEvents).where(eq(calendarBlockEvents.id, copy.id));
      });
      const role = place.role === "owner" ? ("owner" as const) : place.memberRole;
      await db
        .update(calendarTargets)
        .set({
          externalCalendarId: null,
          calendarName: null,
          // The whole team's fit in a calendar apart; in their own, only theirs.
          resourceIds: target.resourceIds ?? defaultChoice({ role, resourceId: place.resourceId }),
        })
        .where(eq(calendarTargets.id, target.id));
    }
  };

  return {
    /** Whether this install has a Google client set up. */
    get available() {
      return google !== null;
    },

    /** What connecting asks for on this install. */
    get access(): CalendarAccess {
      return google?.calendarAccess ?? "separate";
    },

    /**
     * Brings an appointment's copies up to date after it was booked, moved or cancelled.
     * Waits for Google, so an online appointment has its link before anything is sent.
     * Never fails the change: what Google doesn't take now is tried again later.
     */
    async appointmentChanged(appointmentId: string): Promise<{ meetingUrl: string | null }> {
      if (google) {
        try {
          // All of them, due or not: the sweep may have just written them as they were before.
          if (await plan(appointmentId)) await syncAppointment(appointmentId, false);
        } catch (error) {
          console.error("calendar: could not sync an appointment", appointmentId, error);
        }
      }
      const [row] = await db
        .select({ meetingUrl: appointments.meetingUrl })
        .from(appointments)
        .where(eq(appointments.id, appointmentId));
      return { meetingUrl: row?.meetingUrl ?? null };
    },

    /**
     * The professionals who can take an online appointment in a business: the ones whose own
     * calendar is connected there. `null` stands for "nobody in particular", possible when an
     * owner or admin is connected (for businesses without professionals).
     */
    async meetingHosts(businessId: string): Promise<Set<string | null>> {
      const hosts = new Set<string | null>();
      if (!google) return hosts;
      for (const watcher of await watchersOf(businessId)) {
        if (watcher.connection.status !== "connected") continue;
        if (watcher.role && watcher.resourceId) hosts.add(watcher.resourceId);
        if (watcher.role === "owner" || watcher.role === "admin") hosts.add(null);
      }
      return hosts;
    },

    /**
     * When the people who take appointments are busy in their own main calendars, from the
     * first date to the last one, for `loadSchedules`. Read it before a transaction, and with
     * `fresh` right before booking; otherwise it can be a minute old. In a business without
     * professionals it's the calendar of whoever hosts its calls. `onlyResource` reads one
     * professional's. Everyone whose calendar counts is in the result, with or without events.
     */
    async busyTimes(
      business: Pick<Business, "id" | "timezone">,
      fromDate: string,
      toDate: string,
      { fresh = false, onlyResource }: { fresh?: boolean; onlyResource?: string } = {},
    ): Promise<OutsideBusy> {
      const busy = new Map<string | null, Interval[]>();
      if (!google) return busy;
      const able = (await watchersOf(business.id)).filter(
        (watcher) => watcher.connection.status === "connected" && watcher.role,
      );
      const readable = (watcher: Watcher | undefined): watcher is Watcher =>
        watcher?.connection.access === "primary" && watcher.target.blocksTimes;
      const people = able
        .filter((watcher) => watcher.resourceId && readable(watcher))
        .filter((watcher) => !onlyResource || watcher.resourceId === onlyResource)
        .map((watcher) => ({ watcher, resourceId: watcher.resourceId }));
      const host = able.find((watcher) => watcher.role !== "professional");
      if (!onlyResource && readable(host) && !(await hasTeam(business.id))) {
        people.push({ watcher: host, resourceId: null });
      }
      if (people.length === 0) return busy;

      // A day more on each side: margins reach past midnight, and so do other time zones.
      const from = new Date(zonedTimeToInstant(fromDate, 0, business.timezone) - DAY_MS);
      const to = new Date(zonedTimeToInstant(addDays(toDate, 1), 0, business.timezone) + DAY_MS);
      const read = await Promise.all(
        people.map(async ({ watcher, resourceId }) => ({
          resourceId,
          events: await busyEvents(watcher.connection, from, to, fresh),
        })),
      );
      const skip = await ownCopies(business.id, [
        ...new Set(read.flatMap(({ events }) => events.map((event) => event.id))),
      ]);
      // An all-day event takes the day as the business lives it.
      const instant = ({ dateTime, date }: { dateTime?: string; date?: string }) =>
        dateTime
          ? new Date(dateTime).getTime()
          : date
            ? zonedTimeToInstant(date, 0, business.timezone)
            : Number.NaN;
      for (const { resourceId, events } of read) {
        const intervals = events
          // One left from before they connected again isn't in `skip`, but says whose it is.
          .filter((event) => !skip.has(event.id) && event.businessId !== business.id)
          .map((event) => ({ start: instant(event.start), end: instant(event.end) }))
          .filter((interval) => interval.end > interval.start);
        busy.set(resourceId, [...(busy.get(resourceId) ?? []), ...intervals]);
      }
      return busy;
    },

    /**
     * Someone blocked time, or took a block off (`removedAt`): the calendars of the people it
     * concerns follow. Never fails the change.
     */
    async blockChanged(blockId: string) {
      try {
        const context = await loadBlock(blockId);
        if (!context) return;
        const now = new Date();
        const wanted = google
          ? context.watchers.filter((watcher) => wantsBlock(watcher, context.block))
          : [];
        if (wanted.length > 0) {
          await db
            .insert(calendarBlockEvents)
            .values(wanted.map((watcher) => ({ targetId: watcher.target.id, blockId, dueAt: now })))
            .onConflictDoNothing();
        }
        await db
          .update(calendarBlockEvents)
          .set({ dueAt: now, attempts: 0 })
          .where(eq(calendarBlockEvents.blockId, blockId));
        await syncBlock(blockId, now.getTime());
      } catch (error) {
        console.error("calendar: could not follow a time block", blockId, error);
      }
    },

    /** The business was renamed: its calendars follow. */
    async businessRenamed(businessId: string) {
      if (!google) return;
      const [business] = await db.select().from(businesses).where(eq(businesses.id, businessId));
      if (!business) return;
      for (const watcher of await watchersOf(businessId)) {
        if (watcher.connection.status !== "connected" || !watcher.target.externalCalendarId)
          continue;
        try {
          await ensureCalendar(watcher, business, await accessToken(watcher.connection));
        } catch (error) {
          console.error("calendar: could not rename a calendar", watcher.target.id, error);
        }
      }
    },

    /** Whether the business's appointments go to anyone's calendar, and to a main one. */
    async usedBy(businessId: string) {
      const watchers = google ? await watchersOf(businessId) : [];
      const connected = watchers.filter(
        ({ connection, role }) => connection.status === "connected" && role !== null,
      );
      return {
        connected: connected.length > 0,
        main: connected.some(({ connection }) => connection.access === "primary"),
      };
    },

    /**
     * The business changed what its events say: the ones to come are written again, the first
     * right away and the rest in `sweep()`. Nobody invited hears about it from Google.
     */
    async detailsChanged(businessId: string) {
      if (!google) return;
      const upcoming = await db
        .select({ id: appointments.id })
        .from(appointments)
        .where(and(eq(appointments.businessId, businessId), gt(appointments.endsAt, new Date())))
        .orderBy(asc(appointments.startsAt));
      if (upcoming.length === 0) return;
      const due = await db
        .update(calendarEvents)
        .set({ dueAt: new Date(), attempts: 0 })
        .where(
          inArray(
            calendarEvents.appointmentId,
            upcoming.map(({ id }) => id),
          ),
        )
        .returning({ appointmentId: calendarEvents.appointmentId });
      const copied = new Set(due.map(({ appointmentId }) => appointmentId));
      const first = upcoming.filter(({ id }) => copied.has(id)).slice(0, INLINE_BACKFILL);
      await inBatches(first, ({ id }) =>
        syncAppointment(id, true).catch((error) =>
          console.error("calendar: could not rewrite an event", id, error),
        ),
      );
    },

    /**
     * Someone's access to a business changed or ended, or which professional they are: their
     * calendar there follows. Someone who starts taking appointments gets them without having
     * to turn the business on.
     */
    async memberChanged(businessId: string, userId: string) {
      if (!google) return;
      try {
        const connection = await connectionOf(userId);
        if (!connection) return;
        let [target] = await db
          .select()
          .from(calendarTargets)
          .where(
            and(
              eq(calendarTargets.connectionId, connection.id),
              eq(calendarTargets.businessId, businessId),
            ),
          );
        if (!target) {
          const place = (await reachOf(userId)).find((row) => row.businessId === businessId);
          if (!place?.resourceId || connection.status !== "connected") return;
          [target] = await db
            .insert(calendarTargets)
            .values({ connectionId: connection.id, businessId, resourceIds: defaultChoice(place) })
            .returning();
        }
        if (!target) return;
        const [watcher] = await watchersOf(businessId, target.id);
        if (!watcher) return;
        // Someone who only got their own appointments and is no longer a professional gets none.
        const none =
          watcher.role !== "professional" &&
          watcher.resourceId === null &&
          target.resourceIds?.length === 0;
        if (!watcher.role || none) await dropTarget(watcher, { deleteCalendar: true });
        else await refreshTarget(target);
      } catch (error) {
        console.error("calendar: could not follow a change of access", error);
      }
    },

    /** The person's connection and, for each business they can see, what goes to it. */
    async overview(userId: string) {
      const connection = await connectionOf(userId);
      const reach = await reachOf(userId);
      const targets = connection ? await targetsOf(connection.id) : [];
      const problems = connection
        ? await db
            .select({ targetId: calendarEvents.targetId, lastError: calendarEvents.lastError })
            .from(calendarEvents)
            .innerJoin(calendarTargets, eq(calendarTargets.id, calendarEvents.targetId))
            .where(
              and(
                eq(calendarTargets.connectionId, connection.id),
                isNotNull(calendarEvents.lastError),
              ),
            )
        : [];
      return {
        connection: connection
          ? {
              provider: connection.provider,
              email: connection.accountEmail,
              status: connection.status,
              access: connection.access,
              connectedAt: connection.createdAt,
            }
          : null,
        businesses: reach.map((place) => {
          const target = targets.find((row) => row.businessId === place.businessId);
          return {
            businessId: place.businessId,
            role: place.role,
            resourceId: place.resourceId,
            enabled: Boolean(target),
            resourceIds: target?.resourceIds ?? null,
            blocksTimes: target?.blocksTimes ?? true,
            failing: target ? problems.filter((row) => row.targetId === target.id).length : 0,
          };
        }),
      };
    },

    /**
     * Stores a connection Google just granted. A different Google account than before starts
     * over: what was written in the old one stays there.
     */
    async connect(userId: string, tokens: GrantedTokens & { access: CalendarAccess }) {
      const existing = await connectionOf(userId);
      const values = {
        accountId: tokens.accountId,
        accountEmail: tokens.email,
        access: tokens.access,
        encryptedRefreshToken: encryptSecret(config.secret, tokens.refreshToken),
        encryptedAccessToken: encryptSecret(config.secret, tokens.accessToken),
        accessTokenExpiresAt: tokens.expiresAt,
        status: "connected" as const,
        lastError: null,
      };
      let connectionId: string;
      if (existing) {
        const sameAccount = existing.accountId === tokens.accountId;
        // From the main calendar back to one per business: only the old access reaches it.
        if (sameAccount && existing.access === "primary" && tokens.access === "separate") {
          try {
            const token = await accessToken(existing);
            for (const target of await targetsOf(existing.id)) {
              await removeUpcoming(target.id, token);
            }
          } catch (error) {
            console.error("calendar: could not clear a main calendar", existing.id, error);
          }
        }
        await db
          .update(calendarConnections)
          .set(values)
          .where(eq(calendarConnections.id, existing.id));
        connectionId = existing.id;
        if (sameAccount && existing.access === "separate" && tokens.access === "primary") {
          await moveToPrimary(existing.id, tokens.accessToken);
        } else if (!sameAccount || existing.access !== tokens.access) {
          await forgetCopies(existing.id);
        }
      } else {
        const [created] = await db
          .insert(calendarConnections)
          .values({ userId, provider: "google", ...values })
          .returning({ id: calendarConnections.id });
        if (!created) throw new Error("connection not saved");
        connectionId = created.id;
      }

      let targets = await targetsOf(connectionId);
      if (targets.length === 0) {
        // First time: the businesses where they take appointments, or their only one.
        const reach = await reachOf(userId);
        const chosen: Place[] = [];
        for (const place of reach) {
          // A whole team's appointments don't land in someone's main calendar unasked.
          const only =
            reach.length === 1 &&
            (tokens.access === "separate" || !(await hasTeam(place.businessId)));
          if (place.role === "professional" || place.resourceId || only) chosen.push(place);
        }
        if (chosen.length > 0) {
          targets = await db
            .insert(calendarTargets)
            .values(
              chosen.map((place) => ({
                connectionId,
                businessId: place.businessId,
                resourceIds: defaultChoice(place),
              })),
            )
            .returning();
        }
      }
      for (const target of targets) {
        try {
          await refreshTarget(target);
        } catch (error) {
          console.error("calendar: could not fill a calendar", target.id, error);
        }
      }
    },

    /**
     * Turns one business on or off for the person, or changes whose appointments go there and
     * whether their own calendar takes their time in it.
     */
    async setTarget(
      userId: string,
      input: {
        businessId: string;
        enabled: boolean;
        resourceIds?: string[] | null;
        blocksTimes?: boolean;
      },
    ) {
      const connection = await connectionOf(userId);
      if (!connection) return "not_connected" as const;
      const place = (await reachOf(userId)).find((row) => row.businessId === input.businessId);
      if (!place) return "business_not_found" as const;
      const [current] = await db
        .select()
        .from(calendarTargets)
        .where(
          and(
            eq(calendarTargets.connectionId, connection.id),
            eq(calendarTargets.businessId, input.businessId),
          ),
        );
      if (!input.enabled) {
        if (current) {
          const [watcher] = await watchersOf(input.businessId, current.id);
          if (watcher) await dropTarget(watcher, { deleteCalendar: true });
        }
        return "ok" as const;
      }
      // A professional's own appointments are theirs to get, and no one else's.
      const resourceIds =
        place.role === "professional"
          ? null
          : input.resourceIds === undefined
            ? defaultChoice(place)
            : input.resourceIds;
      const { blocksTimes } = input;
      let target = current;
      if (target) {
        if (blocksTimes !== undefined) {
          await db
            .update(calendarTargets)
            .set({ blocksTimes })
            .where(eq(calendarTargets.id, target.id));
          // Only what's read from Google changes, not what's written there.
          if (input.resourceIds === undefined) return "ok" as const;
        }
        if (input.resourceIds !== undefined) {
          [target] = await db
            .update(calendarTargets)
            .set({ resourceIds })
            .where(eq(calendarTargets.id, target.id))
            .returning();
        }
      } else {
        [target] = await db
          .insert(calendarTargets)
          .values({
            connectionId: connection.id,
            businessId: input.businessId,
            resourceIds,
            ...(blocksTimes === undefined ? {} : { blocksTimes }),
          })
          .returning();
      }
      if (target && connection.status === "connected") await refreshTarget(target);
      return "ok" as const;
    },

    /**
     * Disconnects the person's calendar: their business calendars, or in their main one the
     * appointments to come, are deleted unless they want to keep them, and the install's
     * access is revoked.
     */
    async disconnect(userId: string, { deleteCalendars }: { deleteCalendars: boolean }) {
      const connection = await connectionOf(userId);
      if (!connection) return;
      if (connection.status === "connected") {
        for (const target of await targetsOf(connection.id)) {
          const [watcher] = await watchersOf(target.businessId, target.id);
          if (watcher) await dropTarget(watcher, { deleteCalendar: deleteCalendars });
        }
        await revokeToken(config, decryptSecret(config.secret, connection.encryptedRefreshToken));
      }
      await db.delete(calendarConnections).where(eq(calendarConnections.id, connection.id));
    },

    /**
     * Retries copies that are due and drops the calendars of people who lost access to a
     * business. Runs with the automations' sweep.
     */
    async sweep(now = Date.now()) {
      if (!google) return;
      const orphans = await db
        .select({ target: calendarTargets })
        .from(calendarTargets)
        .innerJoin(calendarConnections, eq(calendarConnections.id, calendarTargets.connectionId))
        .innerJoin(users, eq(users.id, calendarConnections.userId))
        .leftJoin(
          businessMembers,
          and(
            eq(businessMembers.businessId, calendarTargets.businessId),
            eq(businessMembers.userId, users.id),
          ),
        )
        .where(and(eq(users.role, "member"), isNull(businessMembers.userId)));
      for (const { target } of orphans) {
        const [watcher] = await watchersOf(target.businessId, target.id);
        if (watcher && !watcher.role) await dropTarget(watcher, { deleteCalendar: true });
      }

      const due = await db
        .selectDistinct({
          appointmentId: calendarEvents.appointmentId,
          dueAt: calendarEvents.dueAt,
        })
        .from(calendarEvents)
        .where(lte(calendarEvents.dueAt, new Date(now)))
        .orderBy(asc(calendarEvents.dueAt))
        .limit(SWEEP_LIMIT);
      const seen = new Set<string>();
      for (const { appointmentId } of due) {
        if (seen.has(appointmentId)) continue;
        seen.add(appointmentId);
        try {
          await syncAppointment(appointmentId, true, now);
        } catch (error) {
          console.error("calendar: sweep could not sync an appointment", appointmentId, error);
        }
      }

      const dueBlocks = await db
        .selectDistinct({ blockId: calendarBlockEvents.blockId })
        .from(calendarBlockEvents)
        .where(lte(calendarBlockEvents.dueAt, new Date(now)))
        .limit(SWEEP_LIMIT);
      for (const { blockId } of dueBlocks) {
        try {
          await syncBlock(blockId, now);
        } catch (error) {
          console.error("calendar: sweep could not sync a time block", blockId, error);
        }
      }
    },
  };
}
