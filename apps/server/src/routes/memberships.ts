import {
  membershipCreateSchema,
  membershipPatchSchema,
  membershipRedeemSchema,
  membershipRenewSchema,
} from "@openturnly/core";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import {
  appointments,
  customers,
  type Membership,
  membershipGrants,
  membershipRedemptions,
  memberships,
  saleItems,
  salePayments,
  sales,
  services,
  users,
} from "../db/schema.ts";
import { closedError } from "../lib/appointment-changes.ts";
import { apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";
import { resolveLocation } from "../lib/locations.ts";
import {
  appointmentCredits,
  membershipUsage,
  membershipView,
  redeemedAppointments,
  usableMembership,
} from "../lib/memberships.ts";
import { chargedAppointments, lockSales, nextSaleNumber } from "../lib/sales.ts";

/** Optional per-business service session memberships / packs (off by default). */
export function membershipRoutes({ db }: Deps) {
  const list = async (businessId: string, where?: { id?: string; customerId?: string }) =>
    db
      .select({
        membership: memberships,
        customer: {
          id: customers.id,
          firstName: customers.firstName,
          lastName: customers.lastName,
          phone: customers.phone,
          email: customers.email,
        },
        service: {
          id: services.id,
          name: services.name,
        },
      })
      .from(memberships)
      .innerJoin(customers, eq(customers.id, memberships.customerId))
      .leftJoin(services, eq(services.id, memberships.serviceId))
      .where(
        and(
          eq(memberships.businessId, businessId),
          where?.id ? eq(memberships.id, where.id) : undefined,
          where?.customerId ? eq(memberships.customerId, where.customerId) : undefined,
        ),
      )
      .orderBy(desc(memberships.createdAt));

  const withUsage = async (
    business: BusinessEnv["Variables"]["business"],
    rows: Awaited<ReturnType<typeof list>>,
  ) => {
    const usage = await membershipUsage(
      db,
      rows.map((row) => row.membership.id),
    );
    return rows.map((row) => ({
      ...membershipView(
        row.membership,
        usage.get(row.membership.id) ?? { granted: 0, used: 0, renewals: 0 },
        business,
      ),
      customer: row.customer,
      service: row.service?.id ? row.service : null,
    }));
  };

  const findMembership = async (businessId: string, id: string): Promise<Membership> => {
    const [row] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.businessId, businessId), eq(memberships.id, id)));
    if (!row) throw apiError(404, "membership_not_found");
    return row;
  };

  return (
    new Hono<BusinessEnv>()
      .use(async (c, next) => {
        if (!c.get("business").membershipsEnabled) throw apiError(403, "forbidden");
        await next();
      })

      .get("/", async (c) => {
        const business = c.get("business");
        const customerId = c.req.query("customerId")?.trim() || undefined;
        return c.json({
          memberships: await withUsage(business, await list(business.id, { customerId })),
        });
      })

      .get("/:membershipId", async (c) => {
        const business = c.get("business");
        const id = c.req.param("membershipId");
        const [item] = await withUsage(business, await list(business.id, { id }));
        if (!item) throw apiError(404, "membership_not_found");

        const [grants, redemptions] = await Promise.all([
          db
            .select({
              id: membershipGrants.id,
              kind: membershipGrants.kind,
              sessions: membershipGrants.sessions,
              amount: membershipGrants.amount,
              validUntil: membershipGrants.validUntil,
              saleId: membershipGrants.saleId,
              saleNumber: sales.number,
              saleStatus: sales.status,
              note: membershipGrants.note,
              createdByName: users.name,
              createdAt: membershipGrants.createdAt,
            })
            .from(membershipGrants)
            .leftJoin(sales, eq(sales.id, membershipGrants.saleId))
            .leftJoin(users, eq(users.id, membershipGrants.createdBy))
            .where(
              and(
                eq(membershipGrants.businessId, business.id),
                eq(membershipGrants.membershipId, id),
              ),
            )
            .orderBy(desc(membershipGrants.createdAt)),
          db
            .select({
              id: membershipRedemptions.id,
              sessions: membershipRedemptions.sessions,
              status: membershipRedemptions.status,
              appointmentId: membershipRedemptions.appointmentId,
              appointmentCode: appointments.code,
              appointmentStartsAt: appointments.startsAt,
              saleId: membershipRedemptions.saleId,
              saleNumber: sales.number,
              saleStatus: sales.status,
              note: membershipRedemptions.note,
              redeemedByName: users.name,
              voidedAt: membershipRedemptions.voidedAt,
              createdAt: membershipRedemptions.createdAt,
            })
            .from(membershipRedemptions)
            .leftJoin(appointments, eq(appointments.id, membershipRedemptions.appointmentId))
            .leftJoin(sales, eq(sales.id, membershipRedemptions.saleId))
            .leftJoin(users, eq(users.id, membershipRedemptions.redeemedBy))
            .where(
              and(
                eq(membershipRedemptions.businessId, business.id),
                eq(membershipRedemptions.membershipId, id),
              ),
            )
            .orderBy(desc(membershipRedemptions.createdAt)),
        ]);

        return c.json({ membership: item, grants, redemptions });
      })

      .post("/", async (c) => {
        const business = c.get("business");
        const input = await parseBody(c, membershipCreateSchema);
        const userId = c.get("user")?.id ?? null;

        const [customer] = await db
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.businessId, business.id), eq(customers.id, input.customerId)));
        if (!customer) throw apiError(404, "customer_not_found");

        const [service] = await db
          .select({ id: services.id, name: services.name })
          .from(services)
          .where(and(eq(services.businessId, business.id), eq(services.id, input.serviceId)));
        if (!service) throw apiError(404, "service_not_found");

        const name = input.name ?? `${service.name} (${input.sessionsTotal})`;
        const id = await db.transaction(async (tx) => {
          await lockSales(tx, business.id);
          const [created] = await tx
            .insert(memberships)
            .values({
              businessId: business.id,
              customerId: customer.id,
              serviceId: service.id,
              serviceName: service.name,
              name,
              sessionsTotal: input.sessionsTotal,
              priceAmount: input.priceAmount,
              validFrom: input.validFrom,
              validUntil: input.validUntil,
              note: input.note ?? null,
              createdBy: userId,
            })
            .returning({ id: memberships.id });
          if (!created) throw apiError(500, "internal_error");

          let saleId: string | null = null;
          if (input.paidWith && input.priceAmount > 0) {
            const location = await resolveLocation(tx, business.id, input.locationId, {
              forBooking: false,
            });
            const [sale] = await tx
              .insert(sales)
              .values({
                businessId: business.id,
                locationId: location.id,
                number: await nextSaleNumber(tx, business.id),
                customerId: customer.id,
                subtotal: input.priceAmount,
                total: input.priceAmount,
                soldBy: userId,
                note: input.note ?? null,
              })
              .returning({ id: sales.id });
            if (!sale) throw apiError(500, "internal_error");
            await tx.insert(saleItems).values({
              saleId: sale.id,
              kind: "membership",
              membershipId: created.id,
              serviceId: service.id,
              name,
              unitPrice: input.priceAmount,
              total: input.priceAmount,
            });
            await tx.insert(salePayments).values({
              saleId: sale.id,
              method: input.paidWith,
              amount: input.priceAmount,
            });
            saleId = sale.id;
          }

          await tx.insert(membershipGrants).values({
            businessId: business.id,
            membershipId: created.id,
            kind: "initial",
            sessions: input.sessionsTotal,
            amount: input.priceAmount,
            validUntil: input.validUntil,
            saleId,
            note: input.note ?? null,
            createdBy: userId,
          });
          return created.id;
        });

        const [membership] = await withUsage(business, await list(business.id, { id }));
        return c.json({ membership }, 201);
      })

      .patch("/:membershipId", async (c) => {
        const business = c.get("business");
        const current = await findMembership(business.id, c.req.param("membershipId"));
        const input = await parseBody(c, membershipPatchSchema);
        const validFrom = input.validFrom !== undefined ? input.validFrom : current.validFrom;
        const validUntil = input.validUntil !== undefined ? input.validUntil : current.validUntil;
        if (validFrom && validUntil && validFrom > validUntil) {
          throw apiError(400, "validation_failed", { validUntil: "end_before_start" });
        }
        await db
          .update(memberships)
          .set(input)
          .where(and(eq(memberships.businessId, business.id), eq(memberships.id, current.id)));
        const [membership] = await withUsage(business, await list(business.id, { id: current.id }));
        return c.json({ membership });
      })

      /** Manual renewal: adds sessions and optionally extends validity (no automatic charges). */
      .post("/:membershipId/renew", async (c) => {
        const business = c.get("business");
        const current = await findMembership(business.id, c.req.param("membershipId"));
        const input = await parseBody(c, membershipRenewSchema);
        const userId = c.get("user")?.id ?? null;

        const nextValidUntil =
          input.validUntil !== undefined ? input.validUntil : current.validUntil;
        if (current.validFrom && nextValidUntil && current.validFrom > nextValidUntil) {
          throw apiError(400, "validation_failed", { validUntil: "end_before_start" });
        }

        await db.transaction(async (tx) => {
          await lockSales(tx, business.id);
          let saleId: string | null = null;
          if (input.paidWith && input.priceAmount > 0) {
            const location = await resolveLocation(tx, business.id, input.locationId, {
              forBooking: false,
            });
            const [sale] = await tx
              .insert(sales)
              .values({
                businessId: business.id,
                locationId: location.id,
                number: await nextSaleNumber(tx, business.id),
                customerId: current.customerId,
                subtotal: input.priceAmount,
                total: input.priceAmount,
                soldBy: userId,
                note: input.note ?? null,
              })
              .returning({ id: sales.id });
            if (!sale) throw apiError(500, "internal_error");
            await tx.insert(saleItems).values({
              saleId: sale.id,
              kind: "membership",
              membershipId: current.id,
              serviceId: current.serviceId,
              name: `${current.name} (+${input.sessions})`,
              unitPrice: input.priceAmount,
              total: input.priceAmount,
            });
            await tx.insert(salePayments).values({
              saleId: sale.id,
              method: input.paidWith,
              amount: input.priceAmount,
            });
            saleId = sale.id;
          }

          await tx.insert(membershipGrants).values({
            businessId: business.id,
            membershipId: current.id,
            kind: "renewal",
            sessions: input.sessions,
            amount: input.priceAmount,
            validUntil: nextValidUntil,
            saleId,
            note: input.note ?? null,
            createdBy: userId,
          });
          await tx
            .update(memberships)
            .set({ validUntil: nextValidUntil, active: true })
            .where(and(eq(memberships.businessId, business.id), eq(memberships.id, current.id)));
        });

        const [membership] = await withUsage(business, await list(business.id, { id: current.id }));
        return c.json({ membership }, 201);
      })

      /** Direct redemption of one session, for an appointment or a counter visit. */
      .post("/:membershipId/redeem", async (c) => {
        const business = c.get("business");
        const membershipId = c.req.param("membershipId");
        const input = await parseBody(c, membershipRedeemSchema);
        const userId = c.get("user")?.id ?? null;

        const redemption = await db.transaction(async (tx) => {
          await lockSales(tx, business.id);
          const [raw] = await tx
            .select()
            .from(memberships)
            .where(and(eq(memberships.businessId, business.id), eq(memberships.id, membershipId)));
          if (!raw) throw apiError(404, "membership_not_found");

          let appointmentId: string | null = null;
          if (input.appointmentId) {
            const [appointment] = await tx
              .select()
              .from(appointments)
              .where(
                and(
                  eq(appointments.businessId, business.id),
                  eq(appointments.id, input.appointmentId),
                ),
              );
            if (!appointment) throw apiError(404, "appointment_not_found");
            if (appointment.status !== "confirmed") throw closedError(appointment);
            if (appointment.customerId !== raw.customerId) {
              throw apiError(409, "membership_customer_mismatch");
            }
            if (!raw.serviceId || appointment.serviceId !== raw.serviceId) {
              throw apiError(409, "membership_service_mismatch");
            }
            const credits = await appointmentCredits(tx, business.id, [appointment]);
            if (
              (appointment.priceAmount !== null &&
                appointment.priceAmount - appointment.discountAmount <=
                  (credits.get(appointment.id) ?? 0)) ||
              (await chargedAppointments(tx, [appointment.id])).size > 0
            ) {
              throw apiError(409, "appointment_paid");
            }
            if ((await redeemedAppointments(tx, [appointment.id])).size > 0) {
              throw apiError(409, "membership_already_redeemed");
            }
            appointmentId = appointment.id;
          }

          await usableMembership(tx, business, raw.id, raw.customerId);
          const [created] = await tx
            .insert(membershipRedemptions)
            .values({
              businessId: business.id,
              membershipId: raw.id,
              customerId: raw.customerId,
              appointmentId,
              saleId: null,
              sessions: 1,
              status: "active",
              note: input.note ?? null,
              redeemedBy: userId,
            })
            .returning();
          if (!created) throw apiError(500, "internal_error");
          return created;
        });

        const [membership] = await withUsage(
          business,
          await list(business.id, { id: membershipId }),
        );
        return c.json({ membership, redemption }, 201);
      })

      /** Voids a direct redemption (sale-linked redemptions are voided by voiding their sale). */
      .post("/:membershipId/redemptions/:redemptionId/void", async (c) => {
        const business = c.get("business");
        const membershipId = c.req.param("membershipId");
        const redemptionId = c.req.param("redemptionId");
        await findMembership(business.id, membershipId);

        await db.transaction(async (tx) => {
          await lockSales(tx, business.id);
          const [row] = await tx
            .select()
            .from(membershipRedemptions)
            .where(
              and(
                eq(membershipRedemptions.businessId, business.id),
                eq(membershipRedemptions.membershipId, membershipId),
                eq(membershipRedemptions.id, redemptionId),
              ),
            );
          if (!row) throw apiError(404, "membership_redemption_not_found");
          if (row.saleId) throw apiError(409, "membership_redemption_from_sale");
          if (row.status === "void") return;
          await tx
            .update(membershipRedemptions)
            .set({ status: "void", voidedAt: new Date() })
            .where(eq(membershipRedemptions.id, row.id));
        });

        const [membership] = await withUsage(
          business,
          await list(business.id, { id: membershipId }),
        );
        return c.json({ membership });
      })

      /** Only memberships never sold and never redeemed can be deleted; otherwise deactivate them. */
      .delete("/:membershipId", async (c) => {
        const business = c.get("business");
        const membership = await findMembership(business.id, c.req.param("membershipId"));
        const [sold] = await db
          .select({ id: saleItems.id })
          .from(saleItems)
          .where(eq(saleItems.membershipId, membership.id))
          .limit(1);
        const [redeemed] = await db
          .select({ id: membershipRedemptions.id })
          .from(membershipRedemptions)
          .where(eq(membershipRedemptions.membershipId, membership.id))
          .limit(1);
        if (sold || redeemed) throw apiError(409, "membership_in_use");
        await db.delete(memberships).where(eq(memberships.id, membership.id));
        return c.body(null, 204);
      })
  );
}
