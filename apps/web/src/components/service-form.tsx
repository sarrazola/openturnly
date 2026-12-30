import {
  checkFormAnswers,
  type FormAnswer,
  type FormAnswers,
  type FormDefinition,
  type FormField,
  visibleFormFields,
} from "@openturnly/core";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { type FieldErrors, fieldMessage } from "../lib/forms.ts";
import { Button, Field, Input, Select, Textarea } from "./ui.tsx";

export type FormValue = { answers: FormAnswers; accepted: boolean };
export const EMPTY_FORM_VALUE: FormValue = { answers: {}, accepted: false };

/**
 * A service form as the customer fills it in: one stage at a time, with conditional fields
 * and the terms on the last stage. The same component is the builder's preview.
 */
export function ServiceForm({
  definition,
  value,
  onChange,
  onComplete,
  submitLabel,
  loading,
  t,
}: {
  definition: FormDefinition;
  value: FormValue;
  onChange: (value: FormValue) => void;
  onComplete: () => void;
  submitLabel: string;
  loading?: boolean;
  t: TFunction;
}) {
  const [stage, setStage] = useState(0);
  const [errors, setErrors] = useState<FieldErrors>({});
  const visible = visibleFormFields(definition, value.answers);
  // A stage whose fields are all hidden is skipped.
  const stages = definition.steps.filter((step) => step.fields.some((f) => visible.has(f.id)));
  const index = Math.min(stage, Math.max(0, stages.length - 1));
  const current = stages[index];
  const last = index >= stages.length - 1;

  const submit = () => {
    const all = checkFormAnswers(definition, value).errors;
    const onStage = (at: number) =>
      (stages[at]?.fields ?? []).some((field) => all[`answers.${field.id}`]);
    if (onStage(index) || (last && all.consent)) {
      setErrors(all);
      return;
    }
    if (!last) {
      setErrors({});
      setStage(index + 1);
      return;
    }
    // Changing a later answer can reveal a required field on an earlier stage.
    const earlier = stages.findIndex((_, at) => onStage(at));
    if (earlier >= 0) {
      setErrors(all);
      setStage(earlier);
      return;
    }
    onComplete();
  };

  const set = (id: string, answer: FormAnswer) => {
    setErrors(({ [`answers.${id}`]: _, ...rest }) => rest);
    onChange({ ...value, answers: { ...value.answers, [id]: answer } });
  };

  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {stages.length > 1 && (
        <p className="text-[13px] font-medium text-zinc-500" aria-live="polite">
          {t("serviceForms.stage", { current: index + 1, total: stages.length })}
        </p>
      )}
      {current?.title && <h3 className="text-base font-semibold text-zinc-900">{current.title}</h3>}
      {current?.fields
        .filter((field) => visible.has(field.id))
        .map((field) => (
          <FieldControl
            key={field.id}
            field={field}
            value={value.answers[field.id]}
            onChange={(answer) => set(field.id, answer)}
            error={fieldMessage(t, "answer", errors[`answers.${field.id}`])}
            t={t}
          />
        ))}
      {last && definition.consent && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-zinc-800">{t("serviceForms.terms")}</p>
          <div
            className="max-h-40 overflow-y-auto rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-[13px] whitespace-pre-line text-zinc-600"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable with the keyboard.
            tabIndex={0}
          >
            {definition.consent.text}
          </div>
          <label className="flex items-start gap-2 text-sm text-zinc-800">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-brand-600"
              checked={value.accepted}
              onChange={(event) => {
                setErrors(({ consent: _, ...rest }) => rest);
                onChange({ ...value, accepted: event.target.checked });
              }}
            />
            {t("serviceForms.accept")}
          </label>
          {errors.consent && (
            <p className="text-[13px] text-red-600" role="alert">
              {fieldMessage(t, "consent", errors.consent)}
            </p>
          )}
        </div>
      )}
      <div className="flex justify-between gap-3">
        {index > 0 ? (
          <Button variant="secondary" onClick={() => setStage(index - 1)}>
            {t("serviceForms.previousStage")}
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" loading={loading}>
          {last ? submitLabel : t("serviceForms.nextStage")}
        </Button>
      </div>
    </form>
  );
}

function FieldControl({
  field,
  value,
  onChange,
  error,
  t,
}: {
  field: FormField;
  value: FormAnswer | undefined;
  onChange: (value: FormAnswer) => void;
  error?: string;
  t: TFunction;
}) {
  const id = useId();
  const text = typeof value === "string" ? value : "";
  if (field.type === "checkbox" || field.type === "multiselect") {
    const chosen = Array.isArray(value) ? value : [];
    const describedBy = error || field.help ? `${id}-description` : undefined;
    return (
      <fieldset className="space-y-2" aria-describedby={describedBy}>
        <legend className="mb-1.5 text-sm font-medium text-zinc-800">
          {field.label}
          {!field.required && (
            <span className="ml-1.5 text-xs font-normal text-zinc-400">{t("common.optional")}</span>
          )}
        </legend>
        {field.type === "checkbox" ? (
          <label className="flex items-center gap-2 text-sm text-zinc-700">
            <input
              type="checkbox"
              className="size-4 accent-brand-600"
              checked={value === true}
              onChange={(event) => onChange(event.target.checked)}
            />
            {t("serviceForms.yes")}
          </label>
        ) : (
          field.options.map((option) => (
            <label key={option} className="flex items-center gap-2 text-sm text-zinc-700">
              <input
                type="checkbox"
                className="size-4 accent-brand-600"
                checked={chosen.includes(option)}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...chosen, option]
                      : chosen.filter((item) => item !== option),
                  )
                }
              />
              {option}
            </label>
          ))
        )}
        {(error || field.help) && (
          <p
            id={describedBy}
            className={error ? "text-[13px] text-red-600" : "text-[13px] text-zinc-500"}
            role={error ? "alert" : undefined}
          >
            {error ?? field.help}
          </p>
        )}
      </fieldset>
    );
  }
  return (
    <Field label={field.label} hint={field.help} optional={!field.required} error={error}>
      {(props) =>
        field.type === "textarea" ? (
          <Textarea
            {...props}
            rows={3}
            maxLength={4000}
            value={text}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : field.type === "select" ? (
          <Select {...props} value={text} onChange={(event) => onChange(event.target.value)}>
            <option value="">{t("booking.chooseOption")}</option>
            {field.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            {...props}
            type={field.type === "date" ? "date" : "text"}
            inputMode={field.type === "number" ? "decimal" : undefined}
            maxLength={field.type === "text" ? 300 : undefined}
            value={text}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    </Field>
  );
}
