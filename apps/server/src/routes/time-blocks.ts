import { instantToZoned, parseTime, timeBlockSchema, zonedTimeToInstant } from "@openturnly/core";
import { and, asc, count, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { appointments, BUSY_STATUSES, resources, timeBlocks } from "../db/schema.ts";
import { apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";

const rangeQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

/** What an agenda shows at once, a month with its edges, and some more. */
const MAX_BUSY_RANGE_MS = 62 * 24 * 60 * 60_000;

/** The same hours without overlaps, in order. */
function merged(intervals: readonly { start: number; end: number }[]) {
  const result: { start: number; end: number }[] = [];
  for (const { start, end } of [...intervals].sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else result.push({ start, end });
  }
  return result;
}

/**
 * Part of a day without bookings, with an optional reason. Admins block anyone's time or
 * everyone's; professionals, their own. Appointments already booked stay.
 */
export function timeBlockRoutes({ db, calendar }: Deps) {
  return (
    new Hono<BusinessEnv>()
      .get("/", async (c) => {
        const access = c.get("access");
        const query = rangeQuery.safeParse(c.req.query());
        if (!query.success) throw apiError(400, "invalid_range");
        const blocks = await db
          .select({
            id: timeBlocks.id,
            resourceId: timeBlocks.resourceId,
            resourceName: resources.name,
            startsAt: timeBlocks.startsAt,
            endsAt: timeBlocks.endsAt,
            reason: timeBlocks.reason,
          })
          .from(timeBlocks)
          .leftJoin(resources, eq(resources.id, timeBlocks.resourceId))
          .where(
            and(
              eq(timeBlocks.businessId, c.get("business").id),
              isNull(timeBlocks.removedAt),
              lt(timeBlocks.startsAt, new Date(query.data.to)),
              gt(timeBlocks.endsAt, new Date(query.data.from)),
              // Theirs, and the ones that take everyone's time.
              access.role === "professional"
                ? or(
                    isNull(timeBlocks.resourceId),
                    eq(timeBlocks.resourceId, access.resourceId ?? ""),
                  )
                : undefined,
            ),
          )
          .orderBy(asc(timeBlocks.startsAt));
        return c.json({ blocks });
      })

      // The hours people have taken in their own main calendars: when, never what. Professionals
      // see theirs; owners and admins, everyone's. `available` says whether anyone's counts.
      .get("/outside", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const query = rangeQuery.safeParse(c.req.query());
        if (!query.success) throw apiError(400, "invalid_range");
        const from = Date.parse(query.data.from);
        const to = Date.parse(query.data.to);
        if (to <= from || to - from > MAX_BUSY_RANGE_MS) throw apiError(400, "invalid_range");
        const isProfessional = access.role === "professional";
        if (isProfessional && !access.resourceId) return c.json({ available: false, busy: [] });

        const dateOf = (instant: number) => instantToZoned(instant, business.timezone).date;
        const byPerson = await calendar.busyTimes(business, dateOf(from), dateOf(to), {
          onlyResource: isProfessional ? (access.resourceId ?? undefined) : undefined,
        });
        const team = await db
          .select({ id: resources.id, name: resources.name })
          .from(resources)
          .where(and(eq(resources.businessId, business.id), eq(resources.active, true)));
        const names = new Map<string | null, string | null>([[null, null]]);
        for (const { id, name } of team) names.set(id, name);
        const people = [...byPerson].filter(([resourceId]) => names.has(resourceId));
        const busy = people
          .flatMap(([resourceId, intervals]) =>
            merged(intervals)
              .filter(({ start, end }) => start < to && end > from)
              .map(({ start, end }) => ({
                resourceId,
                resourceName: names.get(resourceId) ?? null,
                startsAt: new Date(Math.max(start, from)).toISOString(),
                endsAt: new Date(Math.min(end, to)).toISOString(),
              })),
          )
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
        return c.json({ available: people.length > 0, busy });
      })

      .post("/", async (c) => {
        const business = c.get("business");
        const access = c.get("access");
        const input = await parseBody(c, timeBlockSchema);
        let { resourceId } = input;
        if (access.role === "professional") {
          if (!access.resourceId) throw apiError(403, "no_profile");
          resourceId = access.resourceId;
        } else if (resourceId) {
          const [found] = await db
            .select({ id: resources.id })
            .from(resources)
            .where(and(eq(resources.businessId, business.id), eq(resources.id, resourceId)));
          if (!found) throw apiError(404, "professional_not_found");
        }
        const at = (time: string) =>
          new Date(zonedTimeToInstant(input.date, parseTime(time), business.timezone));
        const startsAt = at(input.start);
        const endsAt = at(input.end);
        const [block] = await db
          .insert(timeBlocks)
          .values({
            businessId: business.id,
            resourceId,
            startsAt,
            endsAt,
            reason: input.reason ?? null,
          })
          .returning();
        if (!block) throw apiError(500, "internal_error");
        await calendar.blockChanged(block.id);
        // Those stay booked: whoever blocks the time decides what to do with them.
        const [booked] = await db
          .select({ total: count() })
          .from(appointments)
          .where(
            and(
              eq(appointments.businessId, business.id),
              inArray(appointments.status, BUSY_STATUSES),
              lt(appointments.startsAt, endsAt),
              gt(appointments.endsAt, startsAt),
              resourceId ? eq(appointments.resourceId, resourceId) : undefined,
            ),
          );
        const { removedAt: _, businessId: __, ...view } = block;
        return c.json({ block: view, appointments: booked?.total ?? 0 }, 201);
      })

      .delete("/:blockId", async (c) => {
        const access = c.get("access");
        const [removed] = await db
          .update(timeBlocks)
          .set({ removedAt: new Date() })
          .where(
            and(
              eq(timeBlocks.businessId, c.get("business").id),
              eq(timeBlocks.id, c.req.param("blockId")),
              isNull(timeBlocks.removedAt),
              access.role === "professional"
                ? eq(timeBlocks.resourceId, access.resourceId ?? "")
                : undefined,
            ),
          )
          .returning({ id: timeBlocks.id });
        if (!removed) throw apiError(404, "time_block_not_found");
        await calendar.blockChanged(removed.id);
        return c.body(null, 204);
      })
  );
}
