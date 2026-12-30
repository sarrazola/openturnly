import { isDateString, todayIn, waitingEntrySchema } from "@openturnly/core";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { customers, locationServices, services, waitingEntries } from "../db/schema.ts";
import { matchCustomer, saveBookingCustomer } from "../lib/customers.ts";
import { apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";
import { resolveLocation } from "../lib/locations.ts";

/** Admin-only, just like the customer list. Entries are preferences, not holds. */
export function waitingListRoutes({ db }: Deps) {
  return new Hono<BusinessEnv>()
    .use(async (c, next) => {
      if (!c.get("business").waitingListEnabled) throw apiError(403, "forbidden");
      await next();
    })
    .get("/", async (c) => {
      const { date = "" } = c.req.query();
      if (!isDateString(date)) throw apiError(400, "invalid_date");
      const entries = await db
        .select({
          id: waitingEntries.id,
          earliest: waitingEntries.earliest,
          latest: waitingEntries.latest,
          locationId: waitingEntries.locationId,
          serviceId: waitingEntries.serviceId,
          customerId: waitingEntries.customerId,
          walkIn: waitingEntries.walkIn,
          createdAt: waitingEntries.createdAt,
          service: services.name,
          firstName: customers.firstName,
          lastName: customers.lastName,
          phone: customers.phone,
          email: customers.email,
        })
        .from(waitingEntries)
        .innerJoin(customers, eq(customers.id, waitingEntries.customerId))
        .innerJoin(services, eq(services.id, waitingEntries.serviceId))
        .where(
          and(eq(waitingEntries.businessId, c.get("business").id), eq(waitingEntries.date, date)),
        )
        .orderBy(asc(waitingEntries.createdAt), asc(waitingEntries.id));
      return c.json({ entries });
    })
    .post("/", async (c) => {
      const business = c.get("business");
      const input = await parseBody(c, waitingEntrySchema);
      const today = todayIn(business.timezone);
      if (input.date < today || (input.walkIn && input.date !== today))
        throw apiError(400, "invalid_date");
      const location = await resolveLocation(db, business.id, input.locationId, {
        forBooking: true,
      });
      const [service] = await db
        .select({ id: services.id })
        .from(services)
        .innerJoin(locationServices, eq(services.id, locationServices.serviceId))
        .where(
          and(
            eq(services.id, input.serviceId),
            eq(services.businessId, business.id),
            eq(services.active, true),
            eq(locationServices.locationId, location.id),
          ),
        );
      if (!service) throw apiError(404, "service_not_found");
      const entry = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${business.id}, 0))`);
        let customerId = input.customerId;
        if (input.customer) {
          const matched = await matchCustomer(tx, business.id, input.customer);
          customerId = await saveBookingCustomer(tx, business.id, matched, input.customer);
        } else if (customerId) {
          const [existing] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(and(eq(customers.id, customerId), eq(customers.businessId, business.id)));
          if (!existing) throw apiError(404, "customer_not_found");
        }
        if (!customerId) throw apiError(400, "validation_failed");
        const [created] = await tx
          .insert(waitingEntries)
          .values({
            businessId: business.id,
            locationId: location.id,
            customerId,
            serviceId: service.id,
            date: input.date,
            earliest: input.earliest,
            latest: input.latest,
            walkIn: input.walkIn,
          })
          .onConflictDoNothing()
          .returning({ id: waitingEntries.id });
        if (!created) throw apiError(409, "already_waiting");
        return created;
      });
      return c.json(entry, 201);
    })
    .delete("/:id", async (c) => {
      await db
        .delete(waitingEntries)
        .where(
          and(
            eq(waitingEntries.id, c.req.param("id")),
            eq(waitingEntries.businessId, c.get("business").id),
          ),
        );
      return c.body(null, 204);
    });
}
