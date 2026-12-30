import { todayIn } from "@openturnly/core";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  type Appointment,
  type Business,
  deposits,
  type Membership,
  membershipGrants,
  membershipRedemptions,
  memberships,
  sales,
} from "../db/schema.ts";
import { apiError } from "./http.ts";
import type { Queryable } from "./schedules.ts";

/**
 * What a membership can do today. "scheduled": starts in the future; "used_up": no sessions left.
 */
export type MembershipState = "active" | "inactive" | "scheduled" | "expired" | "used_up";

export type MembershipUsage = {
  /** Total sessions granted by active (non-void) initial sales and manual renewals. */
  granted: number;
  /** Sessions consumed by active (non-void) redemptions. */
  used: number;
  /** Number of active manual renewals. */
  renewals: number;
};

/** Appointments among `ids` already covered by an active membership redemption. */
export async function redeemedAppointments(db: Queryable, ids: string[]) {
  if (ids.length === 0) return new Map<string, { id: string; membershipId: string }>();
  const rows = await db
    .select({
      appointmentId: membershipRedemptions.appointmentId,
      id: membershipRedemptions.id,
      membershipId: membershipRedemptions.membershipId,
    })
    .from(membershipRedemptions)
    .where(
      and(
        inArray(membershipRedemptions.appointmentId, ids),
        eq(membershipRedemptions.status, "active"),
      ),
    );
  return new Map(
    rows.flatMap((row) =>
      row.appointmentId
        ? [[row.appointmentId, { id: row.id, membershipId: row.membershipId }] as const]
        : [],
    ),
  );
}

/** Granted and redeemed sessions per membership, ignoring voided sales and voided redemptions. */
export async function membershipUsage(db: Queryable, ids: string[]) {
  const usage = new Map<string, MembershipUsage>(
    ids.map((id) => [id, { granted: 0, used: 0, renewals: 0 }]),
  );
  if (ids.length === 0) return usage;

  const [grants, redemptions] = await Promise.all([
    db
      .select({
        membershipId: membershipGrants.membershipId,
        granted: sql<number>`coalesce(sum(${membershipGrants.sessions}), 0)`.mapWith(Number),
        renewals:
          sql<number>`coalesce(sum(case when ${membershipGrants.kind} = 'renewal' then 1 else 0 end), 0)`.mapWith(
            Number,
          ),
      })
      .from(membershipGrants)
      .leftJoin(sales, eq(sales.id, membershipGrants.saleId))
      .where(
        and(
          inArray(membershipGrants.membershipId, ids),
          or(isNull(membershipGrants.saleId), eq(sales.status, "paid")),
        ),
      )
      .groupBy(membershipGrants.membershipId),
    db
      .select({
        membershipId: membershipRedemptions.membershipId,
        used: sql<number>`coalesce(sum(${membershipRedemptions.sessions}), 0)`.mapWith(Number),
      })
      .from(membershipRedemptions)
      .where(
        and(
          inArray(membershipRedemptions.membershipId, ids),
          eq(membershipRedemptions.status, "active"),
        ),
      )
      .groupBy(membershipRedemptions.membershipId),
  ]);

  for (const row of grants) {
    const entry = usage.get(row.membershipId);
    if (entry) {
      entry.granted = row.granted;
      entry.renewals = row.renewals;
    }
  }
  for (const row of redemptions) {
    const entry = usage.get(row.membershipId);
    if (entry) entry.used = row.used;
  }
  return usage;
}

export function membershipState(
  membership: Membership,
  usage: MembershipUsage,
  today: string,
): MembershipState {
  if (!membership.active) return "inactive";
  if (membership.validFrom && membership.validFrom > today) return "scheduled";
  if (membership.validUntil && membership.validUntil < today) return "expired";
  if (usage.granted - usage.used <= 0) return "used_up";
  return "active";
}

export function membershipView(membership: Membership, usage: MembershipUsage, business: Business) {
  return {
    ...membership,
    sessionsGranted: usage.granted,
    sessionsUsed: usage.used,
    sessionsRemaining: Math.max(0, usage.granted - usage.used),
    renewals: usage.renewals,
    state: membershipState(membership, usage, todayIn(business.timezone)),
  };
}

/**
 * Checks that a membership belongs to the business, matches the customer (and service if given),
 * and is currently active with at least one session left.
 */
export async function usableMembership(
  db: Queryable,
  business: Business,
  id: string,
  customerId: string | null,
  serviceId?: string | null,
) {
  const [membership] = await db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, business.id), eq(memberships.id, id)));
  if (!membership) throw apiError(404, "membership_not_found");
  if (!customerId || membership.customerId !== customerId) {
    throw apiError(409, "membership_customer_mismatch");
  }
  if (serviceId !== undefined && (!membership.serviceId || membership.serviceId !== serviceId)) {
    throw apiError(409, "membership_service_mismatch");
  }
  const usage = (await membershipUsage(db, [membership.id])).get(membership.id) ?? {
    granted: 0,
    used: 0,
    renewals: 0,
  };
  const view = membershipView(membership, usage, business);
  if (view.state !== "active") {
    throw apiError(409, "membership_unusable", { membership: view.state });
  }
  return view;
}

export type PlannedMembershipRedemption = {
  membershipId: string;
  customerId: string;
  appointmentId: string | null;
};

/** Count even unticked appointment deposits, excluding the tip collected online. */
export async function appointmentCredits(
  tx: Queryable,
  businessId: string,
  visits: Pick<Appointment, "id" | "onlineTip" | "status">[],
) {
  const credits = new Map<string, number>();
  if (!visits.length) return credits;
  const rows = await tx
    .select({ id: deposits.appointmentId, amount: deposits.amount, method: deposits.method })
    .from(deposits)
    .where(
      and(
        eq(deposits.businessId, businessId),
        inArray(
          deposits.appointmentId,
          visits.map((visit) => visit.id),
        ),
        eq(deposits.status, "active"),
        isNull(deposits.appliedSaleId),
      ),
    );
  // Cancellation releases the full deposit as customer credit, including the tip.
  const tips = new Map(
    visits.map((visit) => [visit.id, visit.status === "cancelled" ? 0 : visit.onlineTip]),
  );
  for (const row of rows) {
    if (!row.id) continue;
    const tip = row.method === "online" ? (tips.get(row.id) ?? 0) : 0;
    if (tip) tips.delete(row.id);
    credits.set(row.id, (credits.get(row.id) ?? 0) + row.amount - tip);
  }
  return credits;
}

/**
 * Validates any "membership" payment lines in a counter/appointment sale, matching each one
 * to a distinct service line of the same service and customer without exceeding its price.
 */
export async function validateMembershipPayments(
  tx: Queryable,
  business: Business,
  customerId: string | null,
  lines: {
    kind: string;
    serviceId: string | null;
    appointmentId: string | null;
    quantity: number;
    total: number;
  }[],
  payments: { method: string; amount: number; membershipId?: string }[],
  visits: Appointment[],
  balanceBeforeTips: number,
): Promise<PlannedMembershipRedemption[]> {
  const membershipPayments = payments.filter((payment) => payment.method === "membership");
  if (membershipPayments.length === 0) return [];
  if (!business.membershipsEnabled) throw apiError(403, "forbidden");
  if (!customerId) {
    throw apiError(400, "validation_failed", { payments: "membership_customer_required" });
  }

  const byId = new Map(visits.map((visit) => [visit.id, visit]));
  const seenVisits = new Set<string>();
  for (const line of lines) {
    if (!line.appointmentId) continue;
    const visit = byId.get(line.appointmentId);
    if (!visit) throw apiError(404, "appointment_not_found");
    if (visit.customerId !== customerId) throw apiError(409, "membership_customer_mismatch");
    if (visit.serviceId !== line.serviceId) throw apiError(409, "membership_service_mismatch");
    if (seenVisits.has(visit.id)) throw apiError(409, "membership_already_redeemed");
    seenVisits.add(visit.id);
  }
  if (seenVisits.size !== visits.length) throw apiError(409, "membership_service_mismatch");
  if (
    membershipPayments.some((payment) => payment.amount <= 0) ||
    membershipPayments.reduce((sum, payment) => sum + payment.amount, 0) > balanceBeforeTips
  ) {
    throw apiError(400, "validation_failed", { payments: "membership_amount" });
  }
  const credits = await appointmentCredits(tx, business.id, visits);
  const limits = lines.map((line) => {
    const unit = Math.floor(line.total / Math.max(1, line.quantity));
    if (!line.appointmentId) return unit;
    const visit = byId.get(line.appointmentId);
    const booked = visit?.priceAmount == null ? unit : visit.priceAmount - visit.discountAmount;
    return Math.min(unit, booked) - (credits.get(line.appointmentId) ?? 0);
  });
  const seenMemberships = new Set<string>();
  const usedLineIndexes = new Set<number>();
  const planned: PlannedMembershipRedemption[] = [];

  for (const payment of membershipPayments) {
    if (!payment.membershipId) {
      throw apiError(400, "validation_failed", { payments: "membership_required" });
    }
    if (seenMemberships.has(payment.membershipId)) {
      throw apiError(400, "validation_failed", { payments: "membership_twice" });
    }
    seenMemberships.add(payment.membershipId);

    const view = await usableMembership(tx, business, payment.membershipId, customerId);
    const lineIndex = lines.findIndex(
      (line, index) =>
        !usedLineIndexes.has(index) &&
        (limits[index] ?? 0) > 0 &&
        line.kind === "service" &&
        line.serviceId !== null &&
        line.serviceId === view.serviceId,
    );
    if (lineIndex === -1) {
      if (
        lines.some(
          (line, index) =>
            line.kind === "service" &&
            line.serviceId === view.serviceId &&
            line.appointmentId &&
            (limits[index] ?? 0) <= 0,
        )
      ) {
        throw apiError(409, "appointment_paid");
      }
      throw apiError(409, "membership_service_mismatch");
    }
    const line = lines[lineIndex];
    if (!line) throw apiError(409, "membership_service_mismatch");
    // One redemption covers at most one session of the matched service line.
    const maxCoverable = limits[lineIndex] ?? 0;
    if (payment.amount > maxCoverable) {
      throw apiError(400, "validation_failed", { payments: "membership_amount" });
    }
    usedLineIndexes.add(lineIndex);
    planned.push({
      membershipId: view.id,
      customerId,
      appointmentId: line.appointmentId,
    });
  }
  return planned;
}

/** Inserts active redemption rows created as part of a paid sale. */
export async function recordMembershipRedemptions(
  tx: Queryable,
  businessId: string,
  saleId: string,
  redeemedBy: string | null,
  planned: PlannedMembershipRedemption[],
) {
  if (planned.length === 0) return;
  await tx.insert(membershipRedemptions).values(
    planned.map((item) => ({
      businessId,
      membershipId: item.membershipId,
      customerId: item.customerId,
      appointmentId: item.appointmentId,
      saleId,
      sessions: 1,
      status: "active" as const,
      redeemedBy,
    })),
  );
}

/**
 * Keeps membership balances and validity coherent when a sale is voided:
 * - Redemptions linked to the voided sale are voided (giving the sessions back).
 * - Grants linked to the voided sale stop counting; if none remain, the membership is deactivated;
 *   if earlier grants remain (e.g. a renewal was voided), validity reverts to the latest active grant.
 */
export async function voidMembershipEffectsForSale(
  tx: Queryable,
  businessId: string,
  saleId: string,
) {
  await tx
    .update(membershipRedemptions)
    .set({ status: "void", voidedAt: new Date() })
    .where(
      and(
        eq(membershipRedemptions.businessId, businessId),
        eq(membershipRedemptions.saleId, saleId),
        eq(membershipRedemptions.status, "active"),
      ),
    );

  const affectedGrants = await tx
    .select({ membershipId: membershipGrants.membershipId })
    .from(membershipGrants)
    .where(and(eq(membershipGrants.businessId, businessId), eq(membershipGrants.saleId, saleId)));
  const affectedIds = [...new Set(affectedGrants.map((row) => row.membershipId))];
  // The sale is already void in this transaction. Throwing rolls back all its effects.
  const usage = await membershipUsage(tx, affectedIds);
  for (const { granted, used } of usage.values()) {
    if (used > granted) throw apiError(409, "membership_sessions_in_use");
  }

  for (const membershipId of affectedIds) {
    const remainingGrants = await tx
      .select({ validUntil: membershipGrants.validUntil })
      .from(membershipGrants)
      .leftJoin(sales, eq(sales.id, membershipGrants.saleId))
      .where(
        and(
          eq(membershipGrants.membershipId, membershipId),
          or(isNull(membershipGrants.saleId), eq(sales.status, "paid")),
        ),
      )
      .orderBy(desc(membershipGrants.createdAt));

    if (remainingGrants.length === 0) {
      await tx
        .update(memberships)
        .set({ active: false })
        .where(and(eq(memberships.businessId, businessId), eq(memberships.id, membershipId)));
    } else {
      await tx
        .update(memberships)
        .set({ validUntil: remainingGrants[0]?.validUntil ?? null })
        .where(and(eq(memberships.businessId, businessId), eq(memberships.id, membershipId)));
    }
  }
}
