import {
  FORM_FIELD_TYPES,
  FORM_OPERATORS,
  FORM_TIMINGS,
  type FormCondition,
  type FormDefinition,
  type FormField,
  type FormTemplateInput,
  formTemplateSchema,
  MAX_FORM_FIELDS,
  MAX_FORM_STEPS,
  moveFormField,
} from "@openturnly/core";
import {
  ArrowDown,
  ArrowUp,
  ClipboardList,
  GripVertical,
  Monitor,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../components/confirm.tsx";
import { EmptyState, Modal, SettingsCard, Switch, Toggle } from "../../components/controls.tsx";
import { EMPTY_FORM_VALUE, type FormValue, ServiceForm } from "../../components/service-form.tsx";
import { toast } from "../../components/toast.tsx";
import {
  Alert,
  Badge,
  Button,
  CopyField,
  Field,
  Input,
  Select,
  Spinner,
  Textarea,
} from "../../components/ui.tsx";
import type { Business } from "../../lib/api.ts";
import { useServices } from "../../lib/catalog.ts";
import { cn } from "../../lib/cn.ts";
import { errorMessage, type FieldErrors, fieldMessage, validate } from "../../lib/forms.ts";
import {
  type FormTemplate,
  formLink,
  useFormResponse,
  useFormResponses,
  useServiceFormMutations,
  useServiceForms,
} from "../../lib/service-forms.ts";

const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

const newField = (): FormField => ({
  id: newId("f"),
  type: "text",
  label: "",
  required: false,
  options: [],
});

type Draft = FormTemplateInput & { id: string | null };

const newDraft = (): Draft => ({
  id: null,
  name: "",
  timing: "during",
  serviceIds: [],
  definition: { steps: [{ id: newId("s"), title: "", fields: [newField()] }], consent: null },
});

const draftOf = (template: FormTemplate): Draft => ({
  id: template.id,
  name: template.name,
  timing: template.timing,
  serviceIds: template.serviceIds,
  definition: template.definition,
});

/** The business's form templates and what customers answered in them. */
export function ServiceFormsTab({ business }: { business: Business }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const forms = useServiceForms(business.id);
  const { enable, remove } = useServiceFormMutations(business.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const onError = (error: unknown) => toast.error(errorMessage(t, error));

  if (forms.isPending) return <Spinner className="py-16" />;
  if (forms.isError) return <Alert>{errorMessage(t, forms.error)}</Alert>;
  if (draft) {
    return <TemplateEditor business={business} initial={draft} onClose={() => setDraft(null)} />;
  }
  const { enabled, templates } = forms.data;
  return (
    <div className="space-y-6">
      <SettingsCard title={t("serviceForms.title")} description={t("serviceForms.description")}>
        <Switch
          label={t("serviceForms.enable")}
          description={t("serviceForms.enableHint")}
          checked={enabled}
          disabled={enable.isPending}
          onChange={(value) => enable.mutate(value, { onError })}
        />
      </SettingsCard>
      {enabled && (
        <SettingsCard
          title={t("serviceForms.templates")}
          description={t("serviceForms.templatesHint")}
          action={
            <Button size="sm" onClick={() => setDraft(newDraft())}>
              <Plus className="size-3.5" aria-hidden />
              {t("serviceForms.newTemplate")}
            </Button>
          }
        >
          {templates.length === 0 ? (
            <EmptyState
              icon={<ClipboardList className="size-5" aria-hidden />}
              title={t("serviceForms.noTemplates")}
            />
          ) : (
            <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
              {templates.map((template) => (
                <li key={template.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-zinc-900">{template.name}</p>
                    <p className="text-[13px] text-zinc-500">
                      {t(`serviceForms.timings.${template.timing}`)} ·{" "}
                      {t("serviceForms.serviceCount", { count: template.serviceIds.length })}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("common.edit")}: ${template.name}`}
                    onClick={() => setDraft(draftOf(template))}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("common.delete")}: ${template.name}`}
                    onClick={async () => {
                      const sure = await confirm({
                        title: t("serviceForms.deleteTitle"),
                        description: t("serviceForms.deleteBody"),
                        confirmLabel: t("common.delete"),
                        tone: "danger",
                      });
                      if (sure) remove.mutate(template.id, { onError });
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SettingsCard>
      )}
      <Responses business={business} />
    </div>
  );
}

type Drag = { kind: "field"; step: number; index: number } | { kind: "step"; step: number };

function TemplateEditor({
  business,
  initial,
  onClose,
}: {
  business: Business;
  initial: Draft;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const services = useServices(business.id);
  const { save } = useServiceFormMutations(business.id);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [value, setValue] = useState<FormValue>(EMPTY_FORM_VALUE);
  const [previewRun, setPreviewRun] = useState(0);
  // Options are typed as "Sí, No"; the text is kept apart so commas and spaces stay put.
  const [optionsText, setOptionsText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      initial.definition.steps.flatMap((step) =>
        step.fields.map((field) => [field.id, field.options.join(", ")]),
      ),
    ),
  );
  const drag = useRef<Drag | null>(null);

  const { steps, consent } = draft.definition;
  const allFields = steps.flatMap((step) => step.fields);
  const setDefinition = (patch: Partial<FormDefinition>) =>
    setDraft((current) => ({ ...current, definition: { ...current.definition, ...patch } }));
  const setStep = (s: number, patch: Partial<FormDefinition["steps"][number]>) =>
    setDefinition({ steps: steps.map((step, i) => (i === s ? { ...step, ...patch } : step)) });
  const setField = (s: number, f: number, patch: Partial<FormField>) =>
    setStep(s, {
      fields: (steps[s]?.fields ?? []).map((field, i) =>
        i === f ? { ...field, ...patch } : field,
      ),
    });
  const moveField = (from: { step: number; index: number }, to: { step: number; index: number }) =>
    setDefinition(moveFormField(draft.definition, from, to));
  const moveStep = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    const next = [...steps];
    const [step] = next.splice(from, 1);
    if (step) next.splice(to, 0, step);
    setDefinition({ steps: next });
  };
  const drop = (s: number, index: number) => {
    const source = drag.current;
    drag.current = null;
    if (source?.kind === "field") moveField(source, { step: s, index });
    else if (source?.kind === "step") moveStep(source.step, s);
  };

  const error = (path: string, field = "answer") => {
    const code = errors[path];
    return code ? fieldMessage(t, field, code) : undefined;
  };

  const submit = () => {
    const { id, ...input } = draft;
    const result = validate(formTemplateSchema, input);
    setErrors(result.errors ?? {});
    if (!result.data) {
      toast.error(t("serviceForms.fixErrors"));
      return;
    }
    save.mutate(
      { id, input: result.data },
      {
        onSuccess: () => {
          toast.success(t("common.saved"));
          onClose();
        },
        onError: (failure) => toast.error(errorMessage(t, failure)),
      },
    );
  };
  const cancel = async () => {
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const leave =
      !dirty ||
      (await confirm({
        title: t("serviceForms.discardTitle"),
        description: t("serviceForms.discardBody"),
        confirmLabel: t("common.discard"),
      }));
    if (leave) onClose();
  };

  // The preview only needs a form that can be drawn, not a complete one.
  const preview: FormDefinition = {
    consent: consent?.text.trim() ? consent : null,
    steps: steps.map((step) => ({
      ...step,
      fields: step.fields.map((field) => ({
        ...field,
        label: field.label || t("serviceForms.untitled"),
      })),
    })),
  };

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]">
      <div className="min-w-0 space-y-4">
        <SettingsCard
          title={t(draft.id ? "serviceForms.editTemplate" : "serviceForms.newTemplate")}
        >
          <Field
            label={t("serviceForms.name")}
            error={errors.name ? fieldMessage(t, "name", errors.name) : undefined}
          >
            {(props) => (
              <Input
                {...props}
                maxLength={120}
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            )}
          </Field>
          <Field
            label={t("serviceForms.timing")}
            hint={t(`serviceForms.timingHints.${draft.timing}`)}
          >
            {(props) => (
              <Select
                {...props}
                value={draft.timing}
                onChange={(event) =>
                  setDraft({ ...draft, timing: event.target.value as Draft["timing"] })
                }
              >
                {FORM_TIMINGS.map((timing) => (
                  <option key={timing} value={timing}>
                    {t(`serviceForms.timings.${timing}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1.5 text-sm font-medium text-zinc-800">
              {t("serviceForms.services")}
            </legend>
            <p className="text-[13px] text-zinc-500">{t("serviceForms.servicesHint")}</p>
            <div className="grid max-h-48 gap-1.5 overflow-y-auto sm:grid-cols-2">
              {(services.data ?? []).map((service) => (
                <label key={service.id} className="flex items-center gap-2 text-sm text-zinc-700">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand-600"
                    checked={draft.serviceIds.includes(service.id)}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        serviceIds: event.target.checked
                          ? [...draft.serviceIds, service.id]
                          : draft.serviceIds.filter((id) => id !== service.id),
                      })
                    }
                  />
                  {service.name}
                </label>
              ))}
            </div>
          </fieldset>
        </SettingsCard>

        {steps.map((step, s) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the buttons do the same from the keyboard.
          <section
            key={step.id}
            className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              drop(s, step.fields.length);
            }}
          >
            <div className="flex items-center gap-2">
              {/* biome-ignore lint/a11y/noStaticElementInteractions: drag handle. */}
              <span
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", step.id);
                  drag.current = { kind: "step", step: s };
                }}
                className="cursor-grab text-zinc-400"
                title={t("serviceForms.drag")}
              >
                <GripVertical className="size-4" aria-hidden />
              </span>
              <Input
                value={step.title}
                maxLength={120}
                placeholder={t("serviceForms.stepTitle", { number: s + 1 })}
                aria-label={t("serviceForms.stepTitle", { number: s + 1 })}
                onChange={(event) => setStep(s, { title: event.target.value })}
              />
              <MoveButtons
                name={step.title || t("serviceForms.stepTitle", { number: s + 1 })}
                up={s > 0 ? () => moveStep(s, s - 1) : undefined}
                down={s < steps.length - 1 ? () => moveStep(s, s + 1) : undefined}
                remove={
                  steps.length > 1
                    ? () => setDefinition({ steps: steps.filter((_, i) => i !== s) })
                    : undefined
                }
              />
            </div>
            {step.fields.length === 0 && (
              <p className="text-[13px] text-amber-700">{t("serviceForms.emptyStep")}</p>
            )}
            {step.fields.map((field, f) => {
              const path = `definition.steps.${s}.fields.${f}`;
              const position = allFields.indexOf(field);
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; the buttons do the same from the keyboard.
                <div
                  key={field.id}
                  className="space-y-3 rounded-lg border border-zinc-200 p-3"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    drop(s, f);
                  }}
                >
                  <div className="flex flex-wrap items-start gap-2">
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: drag handle. */}
                    <span
                      draggable
                      onDragStart={(event) => {
                        event.stopPropagation();
                        event.dataTransfer.setData("text/plain", field.id);
                        drag.current = { kind: "field", step: s, index: f };
                      }}
                      className="mt-2.5 cursor-grab text-zinc-400"
                      title={t("serviceForms.drag")}
                    >
                      <GripVertical className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-40 flex-1">
                      <Input
                        value={field.label}
                        maxLength={200}
                        placeholder={t("serviceForms.question")}
                        aria-label={t("serviceForms.question")}
                        aria-invalid={Boolean(errors[`${path}.label`]) || undefined}
                        onChange={(event) => setField(s, f, { label: event.target.value })}
                      />
                    </div>
                    <Select
                      className="w-40"
                      aria-label={t("bookingForm.type")}
                      value={field.type}
                      onChange={(event) =>
                        setField(s, f, { type: event.target.value as FormField["type"] })
                      }
                    >
                      {FORM_FIELD_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(`serviceForms.types.${type}`)}
                        </option>
                      ))}
                    </Select>
                    <MoveButtons
                      name={field.label || t("serviceForms.untitled")}
                      up={
                        f > 0
                          ? () => moveField({ step: s, index: f }, { step: s, index: f - 1 })
                          : s > 0
                            ? () =>
                                moveField(
                                  { step: s, index: f },
                                  { step: s - 1, index: steps[s - 1]?.fields.length ?? 0 },
                                )
                            : undefined
                      }
                      down={
                        f < step.fields.length - 1
                          ? () => moveField({ step: s, index: f }, { step: s, index: f + 1 })
                          : s < steps.length - 1
                            ? () => moveField({ step: s, index: f }, { step: s + 1, index: 0 })
                            : undefined
                      }
                      remove={
                        allFields.length > 1
                          ? () => setStep(s, { fields: step.fields.filter((_, i) => i !== f) })
                          : undefined
                      }
                    />
                  </div>
                  <Input
                    value={field.help ?? ""}
                    maxLength={300}
                    placeholder={t("serviceForms.help")}
                    aria-label={t("serviceForms.help")}
                    onChange={(event) => setField(s, f, { help: event.target.value })}
                  />
                  {(field.type === "select" || field.type === "multiselect") && (
                    <div>
                      <Input
                        value={optionsText[field.id] ?? ""}
                        placeholder={t("bookingForm.optionsPlaceholder")}
                        aria-label={t("bookingForm.options")}
                        aria-invalid={Boolean(errors[`${path}.options`]) || undefined}
                        onChange={(event) => {
                          const text = event.target.value;
                          setOptionsText((current) => ({ ...current, [field.id]: text }));
                          setField(s, f, {
                            options: text
                              .split(",")
                              .map((option) => option.trim())
                              .filter(Boolean),
                          });
                        }}
                      />
                      {errors[`${path}.options`] && (
                        <p className="mt-1 text-[13px] text-red-600">
                          {error(`${path}.options`, "options")}
                        </p>
                      )}
                    </div>
                  )}
                  <ConditionEditor
                    earlier={allFields.slice(0, position)}
                    condition={field.showIf ?? null}
                    onChange={(showIf) => setField(s, f, { showIf })}
                  />
                  {errors[`${path}.showIf`] && (
                    <p className="text-[13px] text-red-600">{error(`${path}.showIf`)}</p>
                  )}
                  <div className="flex items-center gap-2 text-[13px] text-zinc-600">
                    <Toggle
                      checked={field.required}
                      onChange={(required) => setField(s, f, { required })}
                      label={t("bookingForm.required")}
                    />
                    <span aria-hidden>{t("bookingForm.required")}</span>
                  </div>
                </div>
              );
            })}
            {allFields.length < MAX_FORM_FIELDS && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setStep(s, { fields: [...step.fields, newField()] })}
              >
                <Plus className="size-3.5" aria-hidden />
                {t("serviceForms.addField")}
              </Button>
            )}
          </section>
        ))}
        {steps.length < MAX_FORM_STEPS && allFields.length < MAX_FORM_FIELDS && (
          <Button
            variant="secondary"
            onClick={() =>
              setDefinition({
                steps: [...steps, { id: newId("s"), title: "", fields: [newField()] }],
              })
            }
          >
            <Plus className="size-4" aria-hidden />
            {t("serviceForms.addStep")}
          </Button>
        )}

        <SettingsCard title={t("serviceForms.terms")}>
          <Switch
            label={t("serviceForms.askConsent")}
            description={t("serviceForms.askConsentHint")}
            checked={consent !== null}
            onChange={(on) => setDefinition({ consent: on ? { text: "" } : null })}
          />
          {consent && (
            <Field label={t("serviceForms.consentText")} error={error("definition.consent.text")}>
              {(props) => (
                <Textarea
                  {...props}
                  rows={6}
                  maxLength={5000}
                  value={consent.text}
                  onChange={(event) => setDefinition({ consent: { text: event.target.value } })}
                />
              )}
            </Field>
          )}
        </SettingsCard>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={cancel} disabled={save.isPending}>
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} loading={save.isPending}>
            {t("common.saveChanges")}
          </Button>
        </div>
      </div>

      <section className="min-w-0 xl:sticky xl:top-6" aria-label={t("settings.previewTitle")}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-zinc-500">{t("settings.previewTitle")}</p>
          <div className="inline-flex rounded-lg bg-zinc-100 p-0.5">
            {(["desktop", "mobile"] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={device === item}
                onClick={() => setDevice(item)}
                className={cn(
                  "flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium",
                  device === item ? "bg-white text-zinc-900 shadow-xs" : "text-zinc-500",
                )}
              >
                {item === "desktop" ? (
                  <Monitor className="size-3" aria-hidden />
                ) : (
                  <Smartphone className="size-3" aria-hidden />
                )}
                {t(`settings.previewDevices.${item}`)}
              </button>
            ))}
          </div>
        </div>
        <div
          className={cn(
            "light rounded-xl border border-zinc-200 bg-white p-5",
            device === "mobile" && "mx-auto max-w-[340px] rounded-[36px] border-4 border-zinc-900",
          )}
        >
          <ServiceForm
            key={previewRun}
            definition={preview}
            value={value}
            onChange={setValue}
            onComplete={() => {
              toast.success(t("serviceForms.previewDone"));
              setValue(EMPTY_FORM_VALUE);
              setPreviewRun((run) => run + 1);
            }}
            submitLabel={i18n.getFixedT(business.locale)("serviceForms.public.send")}
            t={i18n.getFixedT(business.locale)}
          />
        </div>
      </section>
    </div>
  );
}

function MoveButtons({
  name,
  up,
  down,
  remove,
}: {
  name: string;
  up?: () => void;
  down?: () => void;
  remove?: () => void;
}) {
  const { t } = useTranslation();
  const actions = [
    { label: t("serviceForms.moveUp"), Icon: ArrowUp, run: up },
    { label: t("serviceForms.moveDown"), Icon: ArrowDown, run: down },
    { label: t("common.delete"), Icon: Trash2, run: remove },
  ];
  return (
    <div className="flex">
      {actions.map(({ label, Icon, run }) => (
        <Button
          key={label}
          variant="ghost"
          size="icon"
          aria-label={`${label}: ${name}`}
          title={label}
          disabled={!run}
          className="disabled:opacity-30"
          onClick={run}
        >
          <Icon className="size-4" aria-hidden />
        </Button>
      ))}
    </div>
  );
}

/** "Show only if <earlier field> <is / is not / was answered> <value>". */
function ConditionEditor({
  earlier,
  condition,
  onChange,
}: {
  earlier: FormField[];
  condition: FormCondition | null;
  onChange: (condition: FormCondition | null) => void;
}) {
  const { t } = useTranslation();
  if (earlier.length === 0 && !condition) return null;
  const source = earlier.find((field) => field.id === condition?.fieldId);
  const choices =
    source?.type === "checkbox"
      ? [
          { value: "true", label: t("serviceForms.checked") },
          { value: "false", label: t("serviceForms.unchecked") },
        ]
      : source?.type === "select" || source?.type === "multiselect"
        ? source.options.map((option) => ({ value: option, label: option }))
        : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        className="min-w-40 flex-1"
        aria-label={t("serviceForms.showIf")}
        value={condition?.fieldId ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value
              ? { fieldId: event.target.value, operator: "answered", value: "" }
              : null,
          )
        }
      >
        <option value="">{t("serviceForms.always")}</option>
        {earlier.map((field) => (
          <option key={field.id} value={field.id}>
            {t("serviceForms.showIfField", { field: field.label || t("serviceForms.untitled") })}
          </option>
        ))}
      </Select>
      {condition && (
        <Select
          className="w-40"
          aria-label={t("serviceForms.operator")}
          value={condition.operator}
          onChange={(event) =>
            onChange({ ...condition, operator: event.target.value as FormCondition["operator"] })
          }
        >
          {FORM_OPERATORS.map((operator) => (
            <option key={operator} value={operator}>
              {t(`serviceForms.operators.${operator}`)}
            </option>
          ))}
        </Select>
      )}
      {condition && condition.operator !== "answered" && choices && (
        <Select
          className="w-40"
          aria-label={t("serviceForms.value")}
          value={condition.value}
          onChange={(event) => onChange({ ...condition, value: event.target.value })}
        >
          <option value="">{t("booking.chooseOption")}</option>
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </Select>
      )}
      {condition && condition.operator !== "answered" && !choices && (
        <Input
          className="w-40"
          maxLength={200}
          aria-label={t("serviceForms.value")}
          placeholder={t("serviceForms.value")}
          value={condition.value}
          onChange={(event) => onChange({ ...condition, value: event.target.value })}
        />
      )}
    </div>
  );
}

function Responses({ business }: { business: Business }) {
  const { t, i18n } = useTranslation();
  const responses = useFormResponses(business.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const detail = useFormResponse(business.id, openId);
  const when = (date: string) =>
    new Intl.DateTimeFormat(i18n.resolvedLanguage ?? "es", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: business.timezone,
    }).format(new Date(date));
  const data = detail.data;
  return (
    <SettingsCard title={t("serviceForms.responses")} description={t("serviceForms.responsesHint")}>
      {responses.isError && <Alert>{errorMessage(t, responses.error)}</Alert>}
      {responses.data?.length === 0 && (
        <p className="text-sm text-zinc-500">{t("serviceForms.noResponses")}</p>
      )}
      {responses.data && responses.data.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {responses.data.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => setOpenId(row.id)}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-zinc-50"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-zinc-900">
                    {row.customer
                      ? `${row.customer.firstName} ${row.customer.lastName}`
                      : row.appointment.code}
                  </span>
                  <span className="block text-[13px] text-zinc-500">
                    {row.templateName} · {row.appointment.serviceName} ·{" "}
                    {when(row.appointment.startsAt)}
                  </span>
                </span>
                <Badge>
                  {t(row.submittedAt ? "serviceForms.answered" : "serviceForms.waiting")}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={openId !== null}
        onClose={() => setOpenId(null)}
        title={data?.templateName ?? t("serviceForms.responses")}
        wide
      >
        {detail.isError && <Alert>{errorMessage(t, detail.error)}</Alert>}
        {detail.isPending && openId !== null && <Spinner className="py-8" />}
        {data && (
          <div className="space-y-4">
            {data.token && (
              <CopyField value={formLink(data.token)} label={t("serviceForms.link")} />
            )}
            {data.answers && (
              <dl className="space-y-3">
                {data.definition.steps
                  .flatMap((step) => step.fields)
                  .filter((field) => data.answers?.[field.id] !== undefined)
                  .map((field) => {
                    const answer = data.answers?.[field.id];
                    return (
                      <div key={field.id}>
                        <dt className="text-[13px] text-zinc-500">{field.label}</dt>
                        <dd className="text-sm whitespace-pre-line text-zinc-900">
                          {typeof answer === "boolean"
                            ? t(answer ? "serviceForms.yes" : "serviceForms.no")
                            : Array.isArray(answer)
                              ? answer.join(", ")
                              : answer}
                        </dd>
                      </div>
                    );
                  })}
              </dl>
            )}
            {data.consentAcceptedAt && data.definition.consent && (
              <div className="space-y-1 rounded-lg bg-zinc-50 p-3">
                <p className="text-[13px] font-medium text-zinc-800">
                  {t("serviceForms.acceptedAt", {
                    version: data.consentVersion,
                    date: when(data.consentAcceptedAt),
                  })}
                </p>
                <p className="text-[13px] whitespace-pre-line text-zinc-600">
                  {data.definition.consent.text}
                </p>
              </div>
            )}
          </div>
        )}
      </Modal>
    </SettingsCard>
  );
}
