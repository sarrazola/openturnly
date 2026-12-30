import { addDays, isDateString, normalizePhone, slotsForDate, todayIn } from "@openturnly/core";
import { and, eq, gt, gte, inArray, isNull, lt, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  type Business,
  restaurantBookings as bookings,
  businesses,
  menuItems as items,
  locations,
  products,
  services,
  menuSettings as settings,
  restaurantTables as tables,
} from "../db/schema.ts";
import { clientIp, networkKey } from "../lib/client-ip.ts";
import { businessCountry } from "../lib/holidays.ts";
import { apiError, type BusinessEnv, type Deps, parseBody, validateWith } from "../lib/http.ts";
import { imageUrls } from "../lib/images.ts";
import { listLocations, resolveLocation } from "../lib/locations.ts";
import { bookingRules, locationCalendar, type Queryable } from "../lib/schedules.ts";

const preferences = z.object({
  published: z.boolean(),
  reservations: z.boolean(),
  durationMin: z.int().min(15).max(720),
});
const label = z.string().trim().min(1).max(120);
const itemSchema = z
  .object({
    section: label,
    name: label,
    description: z.string().trim().max(1500),
    photo: z.union([z.literal(""), z.url({ protocol: /^https$/ }).max(2048)]),
    priceAmount: z.int().nonnegative().nullable(),
    available: z.boolean(),
    position: z.int().min(0).max(99999),
    productId: label.nullable(),
    serviceId: label.nullable(),
  })
  .refine(
    (i) => !(i.productId && i.serviceId) && (i.productId || i.serviceId || i.priceAmount !== null),
  );
const party = z.coerce.number().int().min(1).max(500);
const tableSchema = z.object({
  name: label,
  kind: z.enum(["table", "room", "booth", "equipment"]).default("table"),
  locationId: label,
  capacity: party,
  active: z.boolean(),
});
const search = z.object({
  locationId: label,
  party,
  date: z.string().refine(isDateString),
  // Tables are interchangeable. Other resources are chosen by name.
  unitId: label.optional(),
});
const request = search.extend({
  time: z.string().regex(/^\d\d:\d\d$/),
  name: label,
  phone: z.string().max(40),
  proof: z.string().max(10000),
});

const saleable = (id: string) =>
  and(eq(products.businessId, id), eq(products.active, true), eq(products.forSale, true));
const listed = (id: string) =>
  and(eq(services.businessId, id), eq(services.active, true), eq(services.listed, true));

async function entries(db: Queryable, businessId: string) {
  const rows = await db
    .select({
      item: items,
      product: { name: products.name, priceAmount: products.priceAmount },
      service: { name: services.name, priceAmount: services.priceAmount },
    })
    .from(items)
    .leftJoin(products, and(eq(items.productId, products.id), saleable(businessId)))
    .leftJoin(services, and(eq(items.serviceId, services.id), listed(businessId)))
    .where(eq(items.businessId, businessId))
    .orderBy(items.position, items.id);
  return rows.map(({ item, product, service }) => {
    const source = product ?? service;
    return { ...item, ...(source ?? {}), visible: !!source || !(item.productId || item.serviceId) };
  });
}

export function menuRoutes({ db }: Deps) {
  return new Hono<BusinessEnv>()
    .use("*", async (c, next) => {
      if (!c.get("business").menuEnabled) throw apiError(403, "forbidden");
      await next();
    })
    .get("/", async (c) => {
      const id = c.get("business").id;
      const [prefs] = await db.select().from(settings).where(eq(settings.businessId, id));
      const choices = await db
        .select({ id: products.id, name: products.name, priceAmount: products.priceAmount })
        .from(products)
        .where(saleable(id))
        .orderBy(products.name);
      const offers = await db
        .select({ id: services.id, name: services.name, priceAmount: services.priceAmount })
        .from(services)
        .where(listed(id))
        .orderBy(services.name);
      const upcoming = await db
        .select({
          id: bookings.id,
          name: bookings.name,
          phone: bookings.phone,
          party: bookings.party,
          startsAt: bookings.startsAt,
          endsAt: bookings.endsAt,
          tableId: tables.id,
        })
        .from(bookings)
        .innerJoin(tables, eq(tables.id, bookings.tableId))
        .where(
          and(
            eq(tables.businessId, id),
            isNull(bookings.cancelledAt),
            gt(bookings.endsAt, new Date()),
          ),
        )
        .orderBy(bookings.startsAt);
      return c.json({
        settings: prefs ?? { published: false, reservations: false, durationMin: 90 },
        products: choices,
        services: offers,
        items: await entries(db, id),
        locations: await listLocations(db, id),
        tables: await db
          .select()
          .from(tables)
          .where(eq(tables.businessId, id))
          .orderBy(tables.name),
        bookings: upcoming,
      });
    })
    .patch("/", async (c) => {
      const input = await parseBody(c, preferences);
      await db
        .insert(settings)
        .values({ ...input, businessId: c.get("business").id })
        .onConflictDoUpdate({ target: settings.businessId, set: input });
      return c.body(null, 204);
    })
    .post("/items", async (c) => {
      const businessId = c.get("business").id;
      const { id, ...input } = await parseBody(
        c,
        z.intersection(itemSchema, z.object({ id: label.optional() })),
      );
      const [source] = input.productId
        ? await db
            .select({ id: products.id })
            .from(products)
            .where(and(saleable(businessId), eq(products.id, input.productId)))
        : input.serviceId
          ? await db
              .select({ id: services.id })
              .from(services)
              .where(and(listed(businessId), eq(services.id, input.serviceId)))
          : [true];
      if (!source) throw apiError(400, "validation_failed");
      if (id) {
        const [row] = await db
          .update(items)
          .set(input)
          .where(and(eq(items.id, id), eq(items.businessId, businessId)))
          .returning({ id: items.id });
        if (!row) throw apiError(404, "not_found");
      } else await db.insert(items).values({ ...input, businessId });
      return c.body(null, 204);
    })
    .delete("/items/:id", async (c) => {
      await db
        .delete(items)
        .where(and(eq(items.businessId, c.get("business").id), eq(items.id, c.req.param("id"))));
      return c.body(null, 204);
    })
    .post("/tables", async (c) => {
      const businessId = c.get("business").id;
      const { id, ...input } = await parseBody(c, tableSchema.extend({ id: label.optional() }));
      await db.transaction(async (tx) => {
        await resolveLocation(tx, businessId, input.locationId, { forBooking: input.active });
        await tx.insert(settings).values({ businessId }).onConflictDoNothing();
        await tx.select().from(settings).where(eq(settings.businessId, businessId)).for("update");
        const [duplicate] = await tx
          .select()
          .from(tables)
          .where(
            and(
              eq(tables.locationId, input.locationId),
              eq(tables.name, input.name),
              id ? ne(tables.id, id) : undefined,
            ),
          );
        if (duplicate) throw apiError(409, "table_exists");
        if (!id) {
          await tx.insert(tables).values({ ...input, businessId });
          return;
        }
        const own = and(
          eq(tables.businessId, businessId),
          eq(tables.id, id),
          eq(tables.locationId, input.locationId),
        );
        const [current] = await tx.select().from(tables).where(own).for("update");
        if (!current) throw apiError(404, "not_found");
        const [large] = await tx
          .select({ id: bookings.id })
          .from(bookings)
          .where(
            and(
              eq(bookings.tableId, id),
              isNull(bookings.cancelledAt),
              gt(bookings.endsAt, new Date()),
              current.kind === input.kind ? gt(bookings.party, input.capacity) : undefined,
            ),
          )
          .limit(1);
        if (large) throw apiError(409, "table_in_use");
        await tx.update(tables).set(input).where(own);
      });
      return c.body(null, 204);
    })
    .delete("/bookings/:id", async (c) => {
      const own = db
        .select({ id: tables.id })
        .from(tables)
        .where(eq(tables.businessId, c.get("business").id));
      await db
        .update(bookings)
        .set({ cancelledAt: new Date() })
        .where(
          and(
            eq(bookings.id, c.req.param("id")),
            inArray(bookings.tableId, own),
            isNull(bookings.cancelledAt),
          ),
        );
      return c.body(null, 204);
    });
}

async function published(db: Queryable, slug: string, lock = false) {
  const query = db
    .select({ business: businesses, prefs: settings })
    .from(settings)
    .innerJoin(businesses, eq(businesses.id, settings.businessId))
    .where(
      and(
        eq(businesses.slug, slug.toLowerCase()),
        eq(businesses.menuEnabled, true),
        eq(settings.published, true),
      ),
    );
  const [row] = await (lock ? query.for("update", { of: settings }) : query);
  if (!row) throw apiError(404, "not_found");
  return row;
}

async function available(
  db: Queryable,
  business: Business,
  duration: number,
  input: z.infer<typeof search>,
) {
  const { date, locationId, party } = input;
  const today = todayIn(business.timezone);
  if (date < today || date > addDays(today, business.maxAdvanceDays)) return [];
  await resolveLocation(db, business.id, locationId, { forBooking: true });
  const candidates = await db
    .select()
    .from(tables)
    .where(
      and(
        eq(tables.businessId, business.id),
        eq(tables.locationId, locationId),
        eq(tables.active, true),
        input.unitId
          ? and(eq(tables.id, input.unitId), ne(tables.kind, "table"))
          : eq(tables.kind, "table"),
        gte(tables.capacity, party),
      ),
    )
    .orderBy(tables.capacity, tables.id);
  if (!candidates.length) return [];
  const { locationHours, closedRows, holidays, blocks, windowStart, windowEnd } =
    await locationCalendar(db, business, locationId, date, date);
  const closedDates = new Set([
    ...holidays,
    ...closedRows.filter((r) => !r.resourceId).map((r) => r.date),
  ]);
  const busy = blocks
    .filter((b) => !b.resourceId)
    .map((b) => ({ start: b.start.getTime(), end: b.end.getTime() }));
  const occupied = await db
    .select({ table: bookings.tableId, start: bookings.startsAt, end: bookings.endsAt })
    .from(bookings)
    .where(
      and(
        inArray(
          bookings.tableId,
          candidates.map((t) => t.id),
        ),
        isNull(bookings.cancelledAt),
        lt(bookings.startsAt, windowEnd),
        gt(bookings.endsAt, windowStart),
      ),
    );
  const schedules = candidates.map((t) => ({
    resourceId: t.id,
    hours: locationHours,
    closedDates,
    busy: [
      ...busy,
      ...occupied
        .filter((o) => o.table === t.id)
        .map((o) => ({ start: o.start.getTime(), end: o.end.getTime() })),
    ],
  }));
  return slotsForDate(date, duration, schedules, bookingRules(business), Date.now());
}

export function publicMenuRoutes({ db, guard, config }: Deps) {
  return new Hono()
    .get("/", async (c) => {
      const { business: b, prefs } = await published(db, c.req.param("slug") ?? "");
      const menu = (await entries(db, b.id))
        .filter((i) => i.visible)
        .map(({ section, name, description, photo, priceAmount, available }) => ({
          section,
          name,
          description,
          photo,
          priceAmount,
          available,
        }));
      const places = prefs.reservations
        ? await db
            .select({
              id: locations.id,
              name: locations.name,
              address: locations.address,
              unitId: tables.id,
              kind: tables.kind,
              unitName: tables.name,
              capacity: tables.capacity,
            })
            .from(locations)
            .innerJoin(tables, eq(tables.locationId, locations.id))
            .where(
              and(
                eq(locations.businessId, b.id),
                eq(locations.active, true),
                eq(tables.businessId, b.id),
                eq(tables.active, true),
              ),
            )
            .orderBy(locations.name, tables.name)
        : [];
      // Do not expose the internal seating plan. Other units must be identifiable to book.
      const bookable = new Map<
        string,
        {
          id: string;
          name: string;
          address: string | null;
          tables: boolean;
          units: { id: string; name: string; kind: string; capacity: number }[];
        }
      >();
      for (const { id, name, address, kind, unitId, unitName, capacity } of places) {
        if (!bookable.has(id)) bookable.set(id, { id, name, address, tables: false, units: [] });
        const place = bookable.get(id);
        if (!place) continue;
        if (kind === "table") place.tables = true;
        else place.units.push({ id: unitId, kind, name: unitName, capacity });
      }
      return c.json({
        name: b.name,
        currency: b.currency,
        locale: b.locale,
        timezone: b.timezone,
        brandColor: b.brandColor,
        pageTheme: b.pageTheme,
        description: b.description,
        address: b.address,
        ...(await imageUrls(db, b.id, b.slug)),
        maxAdvanceDays: b.maxAdvanceDays,
        durationMin: prefs.durationMin,
        items: menu,
        locations: [...bookable.values()],
      });
    })
    .get("/slots", async (c) => {
      if (!guard.allow.availability(networkKey(clientIp(c, config.trustProxy))))
        throw apiError(429, "too_many_requests");
      const { business, prefs } = await published(db, c.req.param("slug") ?? "");
      if (!prefs.reservations) throw apiError(404, "not_found");
      const slots = await available(
        db,
        business,
        prefs.durationMin,
        validateWith(search, c.req.query()),
      );
      return c.json({ times: slots.map((s) => s.time) });
    })
    .post("/bookings", async (c) => {
      const slug = c.req.param("slug") ?? "";
      const { business, prefs } = await published(db, slug);
      if (!prefs.reservations) throw apiError(404, "not_found");
      const input = await parseBody(c, request);
      const phone = normalizePhone(input.phone, businessCountry(business) ?? undefined);
      if (!phone) throw apiError(400, "validation_failed", { phone: "invalid_phone" });
      const surge = await guard.surge(business.id);
      const problem = await guard.spendProof(
        input.proof,
        business.id,
        surge.active ? "protected" : "normal",
      );
      if (problem) throw apiError(403, "challenge_failed");
      if (
        guard.capped(surge) ||
        !guard.allow.booking(business.id, networkKey(clientIp(c, config.trustProxy)), surge) ||
        !guard.allow.contact(business.id, phone)
      )
        throw apiError(429, "too_many_requests");
      const result = await db.transaction(async (tx) => {
        // Serialize per menu, then recompute against committed bookings under READ COMMITTED.
        const current = await published(tx, slug, true);
        if (!current.prefs.reservations || current.business.id !== business.id)
          throw apiError(404, "not_found");
        const slots = await available(tx, current.business, current.prefs.durationMin, input);
        const slot = slots.find((s) => s.time === input.time);
        const tableId = slot?.resourceIds[0];
        if (!slot || !tableId) throw apiError(409, "slot_taken");
        const startsAt = new Date(slot.start);
        const endsAt = new Date(slot.end);
        const [duplicate] = await tx
          .select({ id: bookings.id })
          .from(bookings)
          .innerJoin(tables, eq(bookings.tableId, tables.id))
          .where(
            and(
              eq(tables.businessId, business.id),
              eq(bookings.phone, phone),
              isNull(bookings.cancelledAt),
              lt(bookings.startsAt, endsAt),
              gt(bookings.endsAt, startsAt),
            ),
          )
          .limit(1);
        if (duplicate) throw apiError(409, "already_booked");
        await tx
          .insert(bookings)
          .values({ tableId, party: input.party, name: input.name, phone, startsAt, endsAt });
        return { startsAt, endsAt, party: input.party };
      });
      guard.noteBooking(business.id);
      return c.json(result, 201);
    });
}
