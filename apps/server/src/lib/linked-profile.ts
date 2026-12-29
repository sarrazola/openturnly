/** Which professional an owner or admin is, so they take appointments without a second account. */

import { and, eq, inArray } from "drizzle-orm";
import { businessMembers, users } from "../db/schema.ts";
import { apiError } from "./http.ts";
import type { Queryable } from "./schedules.ts";

/**
 * Makes an owner or admin this professional, or nobody. Each person is one professional per
 * business, and each professional one person. Returns the people it changed.
 */
export async function setLinkedUser(
  tx: Queryable,
  businessId: string,
  resourceId: string,
  userId: string | null,
) {
  const holders = await tx
    .select({ userId: businessMembers.userId, role: businessMembers.role })
    .from(businessMembers)
    .where(
      and(eq(businessMembers.businessId, businessId), eq(businessMembers.resourceId, resourceId)),
    );
  if (holders.some((holder) => holder.userId === userId)) return [];
  if (holders.some((holder) => holder.role === "professional")) {
    // Their access is what links them: it's changed there.
    if (userId === null) return [];
    throw apiError(409, "profile_taken", { linkedUserId: "profile_taken" });
  }
  const changed = holders.map((holder) => holder.userId);
  if (changed.length > 0) {
    await tx
      .update(businessMembers)
      .set({ resourceId: null })
      .where(
        and(eq(businessMembers.businessId, businessId), inArray(businessMembers.userId, changed)),
      );
  }
  if (userId === null) return changed;
  const [user] = await tx
    .select({ role: users.role, memberRole: businessMembers.role })
    .from(users)
    .leftJoin(
      businessMembers,
      and(eq(businessMembers.userId, users.id), eq(businessMembers.businessId, businessId)),
    )
    .where(eq(users.id, userId));
  if (user?.role !== "owner" && user?.memberRole !== "admin") {
    throw apiError(400, "validation_failed", { linkedUserId: "invalid_value" });
  }
  await tx
    .insert(businessMembers)
    .values({ businessId, userId, role: "admin", resourceId })
    .onConflictDoUpdate({
      target: [businessMembers.businessId, businessMembers.userId],
      set: { resourceId },
    });
  return [...changed, userId];
}
