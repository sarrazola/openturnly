/**
 * Service forms (see core's forms.ts): which form a service asks for, the copy each
 * appointment keeps, and the private link to fill it in after booking.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { checkFormAnswers, type FormAnswers, type FormSubmissionInput } from "@openturnly/core";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  type FormTemplate,
  formSettings,
  formSubmissions,
  formTemplateServices,
  formTemplates,
} from "../db/schema.ts";
import { apiError } from "./http.ts";

/** How long after the appointment starts its form can still be filled in. */
export const FORM_LINK_DAYS = 30;

const sign = (secret: string, id: string) =>
  createHmac("sha256", secret).update(`service-form:${id}`).digest("base64url");

/**
 * The private part of a form's link. Derived from SECRET rather than stored, so it can't be
 * guessed, a copy of the database doesn't open any form, and staff can copy it again.
 */
export const formToken = (secret: string, submissionId: string) =>
  `${submissionId}.${sign(secret, submissionId)}`;

/** The submission a link points at, or null when it wasn't made by this server. */
export function readFormToken(secret: string, token: string): string | null {
  const [id, signature, ...rest] = token.split(".");
  if (!id || !signature || rest.length > 0) return null;
  const given = Buffer.from(signature);
  const expected = Buffer.from(sign(secret, id));
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

export async function formsEnabled(db: Pick<Db, "select">, businessId: string) {
  const [row] = await db
    .select({ enabled: formSettings.enabled })
    .from(formSettings)
    .where(eq(formSettings.businessId, businessId));
  return row?.enabled ?? false;
}

/** The form a service asks for, or null (always null while the business has them off). */
export async function findServiceForm(
  db: Pick<Db, "select">,
  businessId: string,
  serviceId: string,
): Promise<FormTemplate | null> {
  if (!(await formsEnabled(db, businessId))) return null;
  const [row] = await db
    .select({ template: formTemplates })
    .from(formTemplateServices)
    .innerJoin(formTemplates, eq(formTemplates.id, formTemplateServices.templateId))
    .where(
      and(eq(formTemplateServices.serviceId, serviceId), eq(formTemplates.businessId, businessId)),
    );
  return row?.template ?? null;
}

/** The forms the booking page has to show itself, by service. */
export async function bookingPageForms(db: Db, businessId: string, visibleIds: string[]) {
  if (!visibleIds.length || !(await formsEnabled(db, businessId))) return {};
  const rows = await db
    .select({ serviceId: formTemplateServices.serviceId, template: formTemplates })
    .from(formTemplateServices)
    .innerJoin(formTemplates, eq(formTemplates.id, formTemplateServices.templateId))
    .where(
      and(
        eq(formTemplates.businessId, businessId),
        eq(formTemplates.timing, "during"),
        inArray(formTemplateServices.serviceId, visibleIds),
      ),
    );
  return Object.fromEntries(
    rows.map(({ serviceId, template }) => [
      serviceId,
      { version: template.version, definition: template.definition },
    ]),
  );
}

export type FilledForm = { answers: FormAnswers; accepted: boolean };

/**
 * Checks the form sent with a booking. Null means it's left to fill in later: the form is
 * for after booking, or an AI agent is booking and can't answer for the customer.
 */
export function checkBookingForm(
  template: FormTemplate,
  sent: Required<FormSubmissionInput> | undefined,
  agent: boolean,
): FilledForm | null {
  if (template.timing !== "during" || (agent && !sent)) return null;
  if (!sent) throw apiError(409, "service_form_required");
  if (sent.version !== template.version) throw apiError(409, "form_changed");
  const checked = checkFormAnswers(template.definition, sent);
  if (!checked.ok) throw apiError(400, "validation_failed", checked.errors);
  return { answers: checked.answers, accepted: Boolean(template.definition.consent) };
}

/** Keeps the appointment's own copy of the form, answered or waiting; returns its id. */
export async function createSubmission(
  db: Pick<Db, "insert">,
  appointment: { id: string; businessId: string },
  template: FormTemplate,
  filled: FilledForm | null,
  now: number,
) {
  const [created] = await db
    .insert(formSubmissions)
    .values({
      businessId: appointment.businessId,
      appointmentId: appointment.id,
      templateId: template.id,
      templateName: template.name,
      version: template.version,
      consentVersion: template.consentVersion,
      definition: template.definition,
      answers: filled?.answers ?? null,
      consentAcceptedAt: filled?.accepted ? new Date(now) : null,
      submittedAt: filled ? new Date(now) : null,
    })
    .returning({ id: formSubmissions.id });
  return created?.id ?? null;
}

/** The link's token for a confirmed appointment whose form is still waiting. */
export async function waitingFormToken(db: Db, secret: string, appointmentId: string) {
  const [row] = await db
    .select({ id: formSubmissions.id })
    .from(formSubmissions)
    .where(
      and(eq(formSubmissions.appointmentId, appointmentId), isNull(formSubmissions.submittedAt)),
    );
  return row ? formToken(secret, row.id) : null;
}
