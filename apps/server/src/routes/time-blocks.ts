import { parseTime, timeBlockSchema, zonedTimeToInstant } from "@openturnly/core";
import { and, asc, count, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { appointments, BUSY_STATUSES, resources, timeBlocks } from "../db/schema.ts";
import { apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";

const rangeQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

/**
 * Part of a day without bookings, with an optional reason. Admins block anyone's time or
 * everyone's; professionals, their own. Appointments already booked stay.
 */
export function timeBlockRoutes({ db, calendar }: Deps) {
  return new Hono<BusinessEnv>()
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
    });
}
