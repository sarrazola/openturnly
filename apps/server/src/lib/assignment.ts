import { and, asc, count, eq, inArray, max, ne, sql } from "drizzle-orm";
import { appointments, resources, type Service } from "../db/schema.ts";
import type { Queryable } from "./schedules.ts";

/** How far back "balanced" looks, so someone new isn't given everything to catch up. */
const BALANCE_DAYS = 30;

/**
 * Who gets an appointment booked with "anyone", among the professionals free at that time:
 *
 * - "balanced": whoever has the fewest of this service, counting the last 30 days and what's
 *   booked ahead; between equals, whoever has gone longest without being given one.
 * - "priority": the first one free in the service's own list, then the rest of the team in
 *   its order.
 *
 * Run it in the booking queue (the business's lock), so two bookings at once don't count the
 * same appointments and go to the same person. `null` when nobody in particular takes it: a
 * location without professionals.
 */
export async function assignProfessional(
  db: Queryable,
  service: Pick<Service, "id" | "assignment" | "assignmentOrder">,
  candidates: readonly (string | null)[],
  {
    ignoreAppointmentId,
    now = Date.now(),
  }: {
    /** An appointment being moved doesn't count for whoever has it now. */
    ignoreAppointmentId?: string;
    now?: number;
  } = {},
): Promise<string | null> {
  const free = candidates.filter((id): id is string => id !== null);
  if (free.length <= 1) return free[0] ?? null;

  // The team's own order settles what's left even.
  const team = (
    await db
      .select({ id: resources.id })
      .from(resources)
      .where(inArray(resources.id, free))
      .orderBy(asc(resources.position), asc(resources.name))
  ).map((row) => row.id);

  if (service.assignment === "priority") {
    return service.assignmentOrder.find((id) => free.includes(id)) ?? team[0] ?? null;
  }

  const since = new Date(now - BALANCE_DAYS * 24 * 60 * 60_000).toISOString();
  const rows = await db
    .select({
      id: appointments.resourceId,
      load: sql`${count()} filter (where ${appointments.startsAt} >= ${since}::timestamptz)`.mapWith(
        Number,
      ),
      last: max(appointments.createdAt),
    })
    .from(appointments)
    .where(
      and(
        eq(appointments.serviceId, service.id),
        inArray(appointments.resourceId, free),
        ne(appointments.status, "cancelled"),
        ignoreAppointmentId ? ne(appointments.id, ignoreAppointmentId) : undefined,
      ),
    )
    .groupBy(appointments.resourceId);
  const standing = team.map((id) => {
    const row = rows.find((item) => item.id === id);
    return { id, load: row?.load ?? 0, last: row?.last?.getTime() ?? 0 };
  });
  // Sorting is stable: people even on both counts stay in the team's order.
  standing.sort((a, b) => a.load - b.load || a.last - b.last);
  return standing[0]?.id ?? null;
}
