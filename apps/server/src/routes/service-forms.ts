import {
  checkFormAnswers,
  formSettingsSchema,
  formSubmissionSchema,
  formTemplateSchema,
} from "@openturnly/core";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { type Context, Hono } from "hono";
import {
  appointments,
  businesses,
  customers,
  formSettings,
  formSubmissions,
  formTemplateServices,
  formTemplates,
  services,
} from "../db/schema.ts";
import { clientIp, networkKey } from "../lib/client-ip.ts";
import { type AppEnv, apiError, type BusinessEnv, type Deps, parseBody } from "../lib/http.ts";
import { imageUrls } from "../lib/images.ts";
import { FORM_LINK_DAYS, formsEnabled, formToken, readFormToken } from "../lib/service-forms.ts";

/** A business's form templates and what its customers answered. Admins only (scoped.ts). */
export function serviceFormRoutes({ db, config }: Deps) {
  const list = async (businessId: string) => {
    const templates = await db
      .select()
      .from(formTemplates)
      .where(eq(formTemplates.businessId, businessId))
      .orderBy(formTemplates.createdAt);
    const assigned =
      templates.length > 0
        ? await db
            .select()
            .from(formTemplateServices)
            .where(
              inArray(
                formTemplateServices.templateId,
                templates.map((template) => template.id),
              ),
            )
        : [];
    return {
      enabled: await formsEnabled(db, businessId),
      templates: templates.map((template) => ({
        ...template,
        serviceIds: assigned
          .filter((row) => row.templateId === template.id)
          .map((row) => row.serviceId),
      })),
    };
  };

  /** Creates a template, or replaces one of the business's. */
  const save = async (c: Context<BusinessEnv>, templateId: string | null) => {
    const business = c.get("business");
    const { serviceIds, ...input } = await parseBody(c, formTemplateSchema);
    const ids = [...new Set(serviceIds)];
    await db.transaction(async (tx) => {
      if (ids.length > 0) {
        const own = await tx
          .select({ id: services.id })
          .from(services)
          .where(and(eq(services.businessId, business.id), inArray(services.id, ids)));
        if (own.length !== ids.length) throw apiError(404, "service_not_found");
      }
      let id = templateId;
      if (id) {
        const [current] = await tx
          .select()
          .from(formTemplates)
          .where(and(eq(formTemplates.id, id), eq(formTemplates.businessId, business.id)))
          .for("update");
        if (!current) throw apiError(404, "form_not_found");
        // Parsed again so key order and defaults can't pass for a change.
        const before = formTemplateSchema.shape.definition.parse(current.definition);
        const changed = JSON.stringify(before) !== JSON.stringify(input.definition);
        const reworded = before.consent?.text !== input.definition.consent?.text;
        await tx
          .update(formTemplates)
          .set({
            ...input,
            version: current.version + (changed ? 1 : 0),
            consentVersion: current.consentVersion + (reworded ? 1 : 0),
            updatedAt: new Date(),
          })
          .where(eq(formTemplates.id, id));
        await tx.delete(formTemplateServices).where(eq(formTemplateServices.templateId, id));
      } else {
        const [created] = await tx
          .insert(formTemplates)
          .values({ ...input, businessId: business.id })
          .returning({ id: formTemplates.id });
        if (!created) throw apiError(500, "internal_error");
        id = created.id;
      }
      if (ids.length > 0) {
        await tx.delete(formTemplateServices).where(inArray(formTemplateServices.serviceId, ids));
        await tx
          .insert(formTemplateServices)
          .values(ids.map((serviceId) => ({ serviceId, templateId: id as string })));
      }
    });
    return c.json(await list(business.id), templateId ? 200 : 201);
  };

  /** Answers can be sensitive: only signed-in people read them, not access keys. */
  const peopleOnly = (c: Context<BusinessEnv>) => {
    if (c.get("access").apiKey) throw apiError(403, "forbidden");
    c.header("Cache-Control", "no-store");
  };

  const responses = () =>
    db
      .select({
        submission: formSubmissions,
        appointment: {
          code: appointments.code,
          status: appointments.status,
          startsAt: appointments.startsAt,
          serviceName: appointments.serviceName,
        },
        customer: { firstName: customers.firstName, lastName: customers.lastName },
      })
      .from(formSubmissions)
      .innerJoin(appointments, eq(appointments.id, formSubmissions.appointmentId))
      .leftJoin(customers, eq(customers.id, appointments.customerId));

  return new Hono<BusinessEnv>()
    .get("/", async (c) => c.json(await list(c.get("business").id)))
    .patch("/settings", async (c) => {
      const { enabled } = await parseBody(c, formSettingsSchema);
      const businessId = c.get("business").id;
      await db
        .insert(formSettings)
        .values({ businessId, enabled })
        .onConflictDoUpdate({ target: formSettings.businessId, set: { enabled } });
      return c.json(await list(businessId));
    })
    .post("/templates", (c) => save(c, null))
    .put("/templates/:id", (c) => save(c, c.req.param("id")))
    .delete("/templates/:id", async (c) => {
      const [removed] = await db
        .delete(formTemplates)
        .where(
          and(
            eq(formTemplates.id, c.req.param("id")),
            eq(formTemplates.businessId, c.get("business").id),
          ),
        )
        .returning({ id: formTemplates.id });
      if (!removed) throw apiError(404, "form_not_found");
      return c.json(await list(c.get("business").id));
    })
    .get("/responses", async (c) => {
      peopleOnly(c);
      const rows = await responses()
        .where(eq(formSubmissions.businessId, c.get("business").id))
        .orderBy(desc(formSubmissions.createdAt))
        .limit(200);
      return c.json({
        responses: rows.map(({ submission, appointment, customer }) => ({
          id: submission.id,
          templateName: submission.templateName,
          createdAt: submission.createdAt,
          submittedAt: submission.submittedAt,
          appointment,
          customer,
        })),
      });
    })
    .get("/responses/:id", async (c) => {
      peopleOnly(c);
      const [row] = await responses().where(
        and(
          eq(formSubmissions.id, c.req.param("id")),
          eq(formSubmissions.businessId, c.get("business").id),
        ),
      );
      if (!row) throw apiError(404, "form_not_found");
      const { submission, appointment, customer } = row;
      return c.json({
        id: submission.id,
        templateName: submission.templateName,
        createdAt: submission.createdAt,
        submittedAt: submission.submittedAt,
        definition: submission.definition,
        answers: submission.answers,
        consentVersion: submission.consentVersion,
        consentAcceptedAt: submission.consentAcceptedAt,
        /** To hand the link to the customer again while the form is still waiting. */
        token: submission.submittedAt ? null : formToken(config.secret, submission.id),
        appointment,
        customer,
      });
    });
}

/**
 * The private link's page. No login: the unguessable token is the permission. It never
 * gives back answers, so a link seen later shows nothing about the customer.
 */
export function publicFormRoutes({ db, config, guard }: Deps) {
  const find = async (c: Context<AppEnv>) => {
    if (!guard.allow.availability(networkKey(clientIp(c, config.trustProxy)))) {
      throw apiError(429, "too_many_requests");
    }
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex");
    const id = readFormToken(config.secret, c.req.param("token") ?? "");
    const [row] = id
      ? await db
          .select({ submission: formSubmissions, appointment: appointments, business: businesses })
          .from(formSubmissions)
          .innerJoin(appointments, eq(appointments.id, formSubmissions.appointmentId))
          .innerJoin(businesses, eq(businesses.id, formSubmissions.businessId))
          .where(eq(formSubmissions.id, id))
      : [];
    if (!row) throw apiError(404, "form_not_found");
    const closesAt = row.appointment.startsAt.getTime() + FORM_LINK_DAYS * 86_400_000;
    const state = row.submission.submittedAt
      ? ("submitted" as const)
      : row.appointment.status !== "confirmed" || Date.now() > closesAt
        ? ("closed" as const)
        : ("open" as const);
    return { ...row, state };
  };

  return new Hono<AppEnv>()
    .get("/:token", async (c) => {
      const { submission, appointment, business, state } = await find(c);
      const { logoUrl, coverUrl } = await imageUrls(db, business.id, business.slug);
      return c.json({
        state,
        business: {
          name: business.name,
          locale: business.locale,
          timezone: business.timezone,
          brandColor: business.brandColor,
          pageTheme: business.pageTheme,
          logoUrl,
          coverUrl,
        },
        visit: { startsAt: appointment.startsAt, service: appointment.serviceName },
        form:
          state === "open"
            ? { name: submission.templateName, definition: submission.definition }
            : null,
      });
    })
    .post("/:token", async (c) => {
      const { submission, state } = await find(c);
      if (state === "submitted") throw apiError(409, "form_submitted");
      if (state === "closed") throw apiError(410, "form_closed");
      const input = await parseBody(c, formSubmissionSchema.omit({ version: true }));
      const checked = checkFormAnswers(submission.definition, input);
      if (!checked.ok) throw apiError(400, "validation_failed", checked.errors);
      const now = new Date();
      const [saved] = await db
        .update(formSubmissions)
        .set({
          answers: checked.answers,
          submittedAt: now,
          consentAcceptedAt: submission.definition.consent ? now : null,
        })
        // Only the first answer counts, even when two arrive at once.
        .where(and(eq(formSubmissions.id, submission.id), isNull(formSubmissions.submittedAt)))
        .returning({ id: formSubmissions.id });
      if (!saved) throw apiError(409, "form_submitted");
      return c.json({ ok: true });
    });
}
