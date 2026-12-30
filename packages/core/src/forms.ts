/**
 * Service forms: reusable templates a business attaches to its services (an intake sheet,
 * a consent form), filled in while booking or later through a private link. Separate from
 * the booking page's own questions, and off until the business turns them on.
 */
import { z } from "zod";
import { isDateString } from "./time.ts";

export const FORM_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "date",
  "select",
  "multiselect",
  "checkbox",
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** "during": part of booking. "after": the customer gets a link with the confirmation. */
export const FORM_TIMINGS = ["during", "after"] as const;
export type FormTiming = (typeof FORM_TIMINGS)[number];

export const FORM_OPERATORS = ["equals", "not_equals", "answered"] as const;
export type FormOperator = (typeof FORM_OPERATORS)[number];

export const MAX_FORM_STEPS = 10;
export const MAX_FORM_FIELDS = 50;
export const MAX_FORM_OPTIONS = 30;

const fieldId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

const conditionSchema = z.object({
  fieldId,
  operator: z.enum(FORM_OPERATORS),
  /** What the answer is compared with; "true" or "false" for a checkbox. */
  value: z.string().trim().max(200).default(""),
});
export type FormCondition = z.infer<typeof conditionSchema>;

const formFieldSchema = z.object({
  id: fieldId,
  type: z.enum(FORM_FIELD_TYPES),
  label: z.string().trim().min(1).max(200),
  help: z.string().trim().max(300).optional(),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(100)).max(MAX_FORM_OPTIONS).default([]),
  /** Shown only when an earlier field's answer matches. */
  showIf: conditionSchema.nullish(),
});
export type FormField = z.infer<typeof formFieldSchema>;

const formStepSchema = z.object({
  id: fieldId,
  title: z.string().trim().max(120).default(""),
  fields: z.array(formFieldSchema).min(1).max(MAX_FORM_FIELDS),
});
export type FormStep = z.infer<typeof formStepSchema>;

export const formDefinitionSchema = z
  .object({
    steps: z.array(formStepSchema).min(1).max(MAX_FORM_STEPS),
    /** Terms the customer has to accept; null for none. */
    consent: z.object({ text: z.string().trim().min(1).max(5000) }).nullable(),
  })
  .superRefine((definition, ctx) => {
    const earlier = new Map<string, FormField>();
    const stepIds = new Set<string>();
    let total = 0;
    definition.steps.forEach((step, s) => {
      if (stepIds.has(step.id)) {
        ctx.addIssue({ code: "custom", message: "invalid_value", path: ["steps", s, "id"] });
      }
      stepIds.add(step.id);
      step.fields.forEach((field, f) => {
        const path = ["steps", s, "fields", f];
        total += 1;
        if (earlier.has(field.id)) {
          ctx.addIssue({ code: "custom", message: "invalid_value", path: [...path, "id"] });
        }
        if (field.type === "select" || field.type === "multiselect") {
          if (field.options.length < 2 || new Set(field.options).size !== field.options.length) {
            ctx.addIssue({
              code: "custom",
              message: "options_required",
              path: [...path, "options"],
            });
          }
        }
        const condition = field.showIf;
        if (condition) {
          const source = earlier.get(condition.fieldId);
          const comparable =
            condition.operator === "answered" ||
            (source?.type === "checkbox"
              ? condition.value === "true" || condition.value === "false"
              : source?.type === "select" || source?.type === "multiselect"
                ? source.options.includes(condition.value)
                : condition.value !== "");
          if (!source || !comparable) {
            ctx.addIssue({
              code: "custom",
              message: "condition_invalid",
              path: [...path, "showIf"],
            });
          }
        }
        earlier.set(field.id, field);
      });
    });
    if (total > MAX_FORM_FIELDS) {
      ctx.addIssue({ code: "custom", message: "too_big", path: ["steps"] });
    }
  });
export type FormDefinition = z.infer<typeof formDefinitionSchema>;

export const formTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  timing: z.enum(FORM_TIMINGS),
  definition: formDefinitionSchema,
  /** The services that ask for it. A service has one form: assigning it here moves it. */
  serviceIds: z.array(z.string().min(1)).max(200),
});
export type FormTemplateInput = z.infer<typeof formTemplateSchema>;

export const formSettingsSchema = z.object({ enabled: z.boolean() });

const formAnswer = z.union([
  z.string().max(4000),
  z.array(z.string().max(200)).max(MAX_FORM_OPTIONS),
  z.boolean(),
]);
export type FormAnswer = z.infer<typeof formAnswer>;
export type FormAnswers = Record<string, FormAnswer>;

/** What a customer sends; checked against the form with `checkFormAnswers`. */
export const formSubmissionSchema = z.object({
  /** The template version the customer saw. */
  version: z.number().int().positive(),
  answers: z
    .record(z.string().max(40), formAnswer)
    .refine((answers) => Object.keys(answers).length <= MAX_FORM_FIELDS, "too_big"),
  accepted: z.boolean().default(false),
});
export type FormSubmissionInput = z.input<typeof formSubmissionSchema>;

/**
 * Moves a field to a position in a step (the same one or another). Conditions that end up
 * pointing forward are left as they are: validation asks the business to fix them.
 */
export function moveFormField<T extends { steps: { fields: unknown[] }[] }>(
  definition: T,
  from: { step: number; index: number },
  to: { step: number; index: number },
): T {
  const steps = definition.steps.map((step) => ({ ...step, fields: [...step.fields] }));
  const source = steps[from.step];
  const target = steps[to.step];
  if (!source || !target || from.index < 0 || from.index >= source.fields.length) {
    return definition;
  }
  const [field] = source.fields.splice(from.index, 1);
  target.fields.splice(Math.max(0, Math.min(to.index, target.fields.length)), 0, field);
  return { ...definition, steps };
}

function isAnswered(answer: FormAnswer | undefined) {
  if (answer === undefined || answer === false) return false;
  if (answer === true) return true;
  return typeof answer === "string" ? answer.trim() !== "" : answer.length > 0;
}

function matches(condition: FormCondition, answer: FormAnswer | undefined) {
  if (condition.operator === "answered") return isAnswered(answer);
  const equal = Array.isArray(answer)
    ? answer.includes(condition.value)
    : typeof answer === "boolean" || condition.value === "true" || condition.value === "false"
      ? String(answer ?? false) === condition.value
      : (answer ?? "").trim() === condition.value;
  return condition.operator === "equals" ? equal : !equal;
}

/**
 * The fields shown for these answers. A field that depends on a hidden one is hidden too,
 * whatever was typed there before it disappeared.
 */
export function visibleFormFields(definition: FormDefinition, answers: FormAnswers) {
  const visible = new Set<string>();
  for (const field of definition.steps.flatMap((step) => step.fields)) {
    const condition = field.showIf;
    if (
      !condition ||
      (visible.has(condition.fieldId) && matches(condition, answers[condition.fieldId]))
    ) {
      visible.add(field.id);
    }
  }
  return visible;
}

function answerProblem(field: FormField, answer: FormAnswer): string | null {
  if (field.type === "checkbox") return typeof answer === "boolean" ? null : "invalid_value";
  if (field.type === "multiselect") {
    return Array.isArray(answer) && answer.every((value) => field.options.includes(value))
      ? null
      : "invalid_value";
  }
  if (typeof answer !== "string") return "invalid_value";
  if (field.type === "select") return field.options.includes(answer) ? null : "invalid_value";
  if (field.type === "number")
    return /^-?\d{1,15}([.,]\d{1,6})?$/.test(answer) ? null : "invalid_value";
  if (field.type === "date") return isDateString(answer) ? null : "invalid_date";
  return answer.length > (field.type === "text" ? 300 : 4000) ? "too_big" : null;
}

/**
 * Checks a customer's answers: only fields that are shown are kept. Errors are keyed
 * "answers.<fieldId>" and "consent".
 */
export function checkFormAnswers(
  definition: FormDefinition,
  input: { answers: FormAnswers; accepted: boolean },
) {
  const visible = visibleFormFields(definition, input.answers);
  const answers: FormAnswers = {};
  const errors: Record<string, string> = {};
  for (const field of definition.steps.flatMap((step) => step.fields)) {
    if (!visible.has(field.id)) continue;
    const raw = input.answers[field.id];
    const answer = typeof raw === "string" ? raw.trim() : raw;
    if (answer === undefined || !isAnswered(answer)) {
      if (field.required) errors[`answers.${field.id}`] = "answer_required";
      else if (answer === false) answers[field.id] = false;
      continue;
    }
    const problem = answerProblem(field, answer);
    if (problem) errors[`answers.${field.id}`] = problem;
    else answers[field.id] = answer;
  }
  if (definition.consent && !input.accepted) errors.consent = "consent_required";
  return { answers, errors, ok: Object.keys(errors).length === 0 };
}
