import { professionalSchema } from "@openturnly/core";
import { and, asc, eq, inArray, max, or } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  type Business,
  businessMembers,
  resourceLocations,
  resourcePhotos,
  resourceServices,
  resources,
  services,
  users,
  weeklyHours,
} from "../db/schema.ts";
import { apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";
import { imageType, MAX_IMAGE_BYTES, photoUrls } from "../lib/images.ts";
import { allLocationIds, setResourceLocations } from "../lib/locations.ts";
import type { Queryable } from "../lib/schedules.ts";

export function professionalRoutes({ db, calendar }: Deps) {
  const findProfessional = async (businessId: string, resourceId: string) => {
    const [professional] = await db
      .select()
      .from(resources)
      .where(and(eq(resources.businessId, businessId), eq(resources.id, resourceId)));
    if (!professional) throw apiError(404, "professional_not_found");
    return professional;
  };

  /** Replaces the services a professional offers, ignoring ids from other businesses. */
  const setServices = async (
    tx: Queryable,
    businessId: string,
    resourceId: string,
    ids: string[],
  ) => {
    await tx.delete(resourceServices).where(eq(resourceServices.resourceId, resourceId));
    if (ids.length === 0) return;
    const valid = await tx
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.businessId, businessId), inArray(services.id, ids)));
    if (valid.length === 0) return;
    await tx
      .insert(resourceServices)
      .values(valid.map((service) => ({ resourceId, serviceId: service.id })));
  };

  /** Who can sign in to the business, and which professional each one is. */
  const accountsOf = async (businessId: string) => {
    const rows = await db
      .select({
        userId: users.id,
        name: users.name,
        email: users.email,
        userRole: users.role,
        memberRole: businessMembers.role,
        resourceId: businessMembers.resourceId,
      })
      .from(users)
      .leftJoin(
        businessMembers,
        and(eq(businessMembers.userId, users.id), eq(businessMembers.businessId, businessId)),
      )
      .where(or(eq(users.role, "owner"), eq(businessMembers.businessId, businessId)))
      .orderBy(asc(users.name));
    return rows.flatMap(({ userRole, memberRole, ...account }) => {
      const role = userRole === "owner" ? ("owner" as const) : memberRole;
      return role ? [{ ...account, role }] : [];
    });
  };

  /**
   * Makes an owner or admin this professional, or nobody. Each person is one professional per
   * business, and each professional one person. Returns the people it changed.
   */
  const setLinkedUser = async (
    tx: Queryable,
    businessId: string,
    resourceId: string,
    userId: string | null,
  ) => {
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
  };

  /** Their calendars follow who takes which appointments. */
  const linksChanged = async (businessId: string, userIds: string[]) => {
    for (const userId of userIds) await calendar.memberChanged(businessId, userId);
  };

  const photoOf = async (business: Business, resourceId: string) =>
    (await photoUrls(db, business.slug, [resourceId])).get(resourceId) ?? null;

  return (
    new Hono<BusinessEnv>()
      .get("/", async (c) => {
        const businessId = c.get("business").id;
        const team = await db
          .select()
          .from(resources)
          .where(eq(resources.businessId, businessId))
          .orderBy(asc(resources.position), asc(resources.name));
        const ids = team.map((professional) => professional.id);
        const [links, places] =
          ids.length > 0
            ? await Promise.all([
                db.select().from(resourceServices).where(inArray(resourceServices.resourceId, ids)),
                db
                  .select()
                  .from(resourceLocations)
                  .where(inArray(resourceLocations.resourceId, ids)),
              ])
            : [[], []];
        // Professionals don't manage who is who.
        const accounts =
          c.get("access").role === "professional" ? [] : await accountsOf(businessId);
        const photos = await photoUrls(db, c.get("business").slug, ids);
        const withOwnHours = new Set(
          (
            await db
              .select({ id: weeklyHours.resourceId })
              .from(weeklyHours)
              .where(eq(weeklyHours.businessId, businessId))
          ).map((row) => row.id),
        );
        return c.json({
          professionals: team.map((professional) => ({
            ...professional,
            serviceIds: links
              .filter((link) => link.resourceId === professional.id)
              .map((link) => link.serviceId),
            locationIds: places
              .filter((place) => place.resourceId === professional.id)
              .map((place) => place.locationId),
            hasOwnHours: withOwnHours.has(professional.id),
            photoUrl: photos.get(professional.id) ?? null,
            linkedUserId:
              accounts.find((account) => account.resourceId === professional.id)?.userId ?? null,
          })),
          accounts: accounts.map(({ resourceId: _, ...account }) => account),
        });
      })

      .post("/", async (c) => {
        const businessId = c.get("business").id;
        const { serviceIds, locationIds, linkedUserId, ...input } = await parseBody(
          c,
          professionalSchema,
        );
        let relinked: string[] = [];
        const professional = await db.transaction(async (tx) => {
          const [last] = await tx
            .select({ position: max(resources.position) })
            .from(resources)
            .where(eq(resources.businessId, businessId));
          const [created] = await tx
            .insert(resources)
            .values({ ...input, businessId, position: (last?.position ?? -1) + 1 })
            .returning();
          if (!created) throw apiError(500, "internal_error");
          await setServices(tx, businessId, created.id, serviceIds);
          await setResourceLocations(
            tx,
            businessId,
            created.id,
            locationIds ?? (await allLocationIds(tx, businessId)),
          );
          if (linkedUserId) {
            relinked = await setLinkedUser(tx, businessId, created.id, linkedUserId);
          }
          return created;
        });
        await linksChanged(businessId, relinked);
        return c.json({ professional: { ...professional, photoUrl: null } }, 201);
      })

      .patch("/:resourceId", async (c) => {
        const businessId = c.get("business").id;
        const current = await findProfessional(businessId, c.req.param("resourceId"));
        const { serviceIds, locationIds, linkedUserId, ...input } = await parseBody(
          c,
          professionalSchema.partial(),
        );
        let relinked: string[] = [];
        const professional = await db.transaction(async (tx) => {
          const [updated] =
            Object.keys(input).length > 0
              ? await tx
                  .update(resources)
                  .set(input)
                  .where(eq(resources.id, current.id))
                  .returning()
              : [current];
          if (serviceIds) await setServices(tx, businessId, current.id, serviceIds);
          if (locationIds) await setResourceLocations(tx, businessId, current.id, locationIds);
          if (linkedUserId !== undefined) {
            relinked = await setLinkedUser(tx, businessId, current.id, linkedUserId);
          }
          return updated;
        });
        await linksChanged(businessId, relinked);
        return c.json({
          professional: {
            ...professional,
            photoUrl: professional ? await photoOf(c.get("business"), professional.id) : null,
          },
        });
      })

      /** Their photo for the booking page. The body is the image file itself. */
      .put(
        "/:resourceId/photo",
        bodyLimit({
          maxSize: MAX_IMAGE_BYTES,
          onError: () => {
            throw apiError(413, "image_too_large");
          },
        }),
        async (c) => {
          const business = c.get("business");
          const professional = await findProfessional(business.id, c.req.param("resourceId"));
          const data = Buffer.from(await c.req.arrayBuffer());
          const contentType = imageType(data);
          if (!contentType) throw apiError(400, "image_invalid");
          await db
            .insert(resourcePhotos)
            .values({ resourceId: professional.id, contentType, data })
            .onConflictDoUpdate({
              target: resourcePhotos.resourceId,
              set: { contentType, data, updatedAt: new Date() },
            });
          return c.json({ photoUrl: await photoOf(business, professional.id) });
        },
      )

      .delete("/:resourceId/photo", async (c) => {
        const professional = await findProfessional(
          c.get("business").id,
          c.req.param("resourceId"),
        );
        await db.delete(resourcePhotos).where(eq(resourcePhotos.resourceId, professional.id));
        return c.json({ photoUrl: null });
      })

      .delete("/:resourceId", async (c) => {
        const professional = await findProfessional(
          c.get("business").id,
          c.req.param("resourceId"),
        );
        // Their past appointments keep the professional's name.
        await db.delete(resources).where(eq(resources.id, professional.id));
        return c.body(null, 204);
      })
  );
}
