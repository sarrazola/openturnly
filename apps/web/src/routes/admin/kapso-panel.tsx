import { kapsoConnectionSchema, WHATSAPP_VARIABLE_DATA } from "@openturnly/core";
import {
  ArrowUpRight,
  CheckCircle2,
  ListChecks,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../components/confirm.tsx";
import { PasswordInput, SettingsCard } from "../../components/controls.tsx";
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
} from "../../components/ui.tsx";
import type { KapsoConnection, KapsoDiscoveredNumber, WhatsappTemplate } from "../../lib/api.ts";
import { useKapso, useKapsoMutations, useKapsoTemplates } from "../../lib/channels.ts";
import { cn } from "../../lib/cn.ts";
import {
  apiFieldErrors,
  errorMessage,
  type FieldErrors,
  fieldMessage,
  validate,
} from "../../lib/forms.ts";

const STATUS_TONES = { connected: "success", error: "danger", disconnected: "neutral" } as const;
const TEMPLATE_TONES: Record<string, "success" | "danger" | "neutral"> = {
  APPROVED: "success",
  REJECTED: "danger",
  PAUSED: "danger",
  DISABLED: "danger",
};

function testVariables(template: WhatsappTemplate) {
  return template.variables.map((name) => ({
    name,
    value: WHATSAPP_VARIABLE_DATA[name] ?? "Test",
  }));
}

/**
 * Kapso WhatsApp setup for either the installation (`businessId` undefined) or one
 * business (`businessId` set). Offers a 4-step guided wizard and manual credential entry.
 */
export function KapsoSetupPanel({ businessId }: { businessId?: string }) {
  const { t } = useTranslation();
  const kapso = useKapso(businessId);
  const [mode, setMode] = useState<"wizard" | "manual">("wizard");

  if (kapso.isPending) return <Spinner />;
  if (kapso.isError) return <Alert>{errorMessage(t, kapso.error)}</Alert>;

  const connection = kapso.data.connection;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-zinc-900">{t("whatsapp.kapso.modeLabel")}</p>
          <p className="text-[13px] text-zinc-500">{t("whatsapp.kapso.modeHint")}</p>
        </div>
        <div className="inline-flex rounded-lg bg-zinc-100 p-0.5" role="tablist">
          {(["wizard", "manual"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={mode === option}
              onClick={() => setMode(option)}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                mode === option
                  ? "bg-white text-zinc-900 shadow-xs"
                  : "text-zinc-500 hover:text-zinc-800",
              )}
            >
              {t(`whatsapp.kapso.modes.${option}`)}
            </button>
          ))}
        </div>
      </div>

      {mode === "wizard" ? (
        <KapsoGuidedWizard businessId={businessId} connection={connection} />
      ) : (
        <KapsoManualCard businessId={businessId} connection={connection} />
      )}

      {connection && <KapsoWebhookCard businessId={businessId} connection={connection} />}
      {connection?.status === "connected" && <KapsoTemplatesCard businessId={businessId} />}
    </div>
  );
}

function KapsoGuidedWizard({
  businessId,
  connection,
}: {
  businessId?: string;
  connection: KapsoConnection | null;
}) {
  const { t } = useTranslation();
  const mutations = useKapsoMutations(businessId);
  const confirm = useConfirm();
  const [apiKey, setApiKey] = useState("");
  const [metaBillingMode, setMetaBillingMode] = useState<"customer_managed" | "partner_managed">(
    "customer_managed",
  );
  const [numbers, setNumbers] = useState<KapsoDiscoveredNumber[]>([]);
  const [discoveredOnce, setDiscoveredOnce] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});

  const saveKey = (event: FormEvent) => {
    event.preventDefault();
    const input = validate(kapsoConnectionSchema, {
      apiKey,
      phoneNumberId: connection?.phoneNumberId ?? "",
      wabaId: connection?.wabaId ?? "",
    });
    setErrors(input.errors ?? {});
    if (!input.data) return;
    if (!input.data.apiKey && !connection?.hasApiKey) {
      setErrors({ apiKey: "required" });
      return;
    }
    mutations.save.mutate(input.data, {
      onSuccess: () => {
        setApiKey("");
        toast.success(t("whatsapp.kapso.keySaved"));
      },
      onError: (failure) => {
        setErrors(apiFieldErrors(failure));
        toast.error(errorMessage(t, failure));
      },
    });
  };

  const generateLink = () => {
    mutations.createSetupLink.mutate(
      { metaBillingMode, provisionPhoneNumber: false },
      {
        onSuccess: () => toast.success(t("whatsapp.kapso.setupLinkReady")),
        onError: (failure) => toast.error(errorMessage(t, failure)),
      },
    );
  };

  const discover = () => {
    mutations.discoverNumbers.mutate(undefined, {
      onSuccess: (result) => {
        if (!result.ok) {
          toast.error(result.error ?? t("whatsapp.notConnected"));
          return;
        }
        setNumbers(result.numbers);
        setDiscoveredOnce(true);
      },
      onError: (failure) => toast.error(errorMessage(t, failure)),
    });
  };

  const pickNumber = (item: KapsoDiscoveredNumber) => {
    mutations.selectNumber.mutate(
      { phoneNumberId: item.phoneNumberId, wabaId: item.wabaId ?? "" },
      {
        onSuccess: ({ connection: saved }) => {
          if (saved?.status === "connected") toast.success(t("whatsapp.connected"));
          else toast.error(saved?.lastError ?? t("whatsapp.notConnected"));
        },
        onError: (failure) => toast.error(errorMessage(t, failure)),
      },
    );
  };

  const forget = async () => {
    const ok = await confirm({
      title: t("whatsapp.removeTitle"),
      description: t("whatsapp.kapso.removeBody"),
      confirmLabel: t("whatsapp.remove"),
      tone: "danger",
    });
    if (!ok) return;
    mutations.remove.mutate(undefined, {
      onSuccess: () => {
        setNumbers([]);
        toast.success(t("whatsapp.removed"));
      },
      onError: (failure) => toast.error(errorMessage(t, failure)),
    });
  };

  const hasKey = Boolean(connection?.hasApiKey);
  const connected = connection?.status === "connected";

  return (
    <SettingsCard
      title={t("whatsapp.kapso.wizardTitle")}
      description={t("whatsapp.kapso.wizardHint")}
      action={
        connection && (
          <Badge tone={STATUS_TONES[connection.status]}>
            {t(`whatsapp.status.${connection.status}`)}
          </Badge>
        )
      }
    >
      {connection?.lastError && <Alert>{connection.lastError}</Alert>}

      {/* Step 1: Project API Key */}
      <form onSubmit={saveKey} className="space-y-3 rounded-lg border border-zinc-200 p-4">
        <WizardStepHeader
          step={1}
          done={hasKey}
          title={t("whatsapp.kapso.step1Title")}
          hint={t("whatsapp.kapso.step1Hint")}
        />
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field
            label={t("whatsapp.kapso.apiKey")}
            hint={hasKey ? t("whatsapp.keepSaved") : t("whatsapp.kapso.apiKeyHint")}
            error={fieldMessage(t, "apiKey", errors.apiKey)}
          >
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            )}
          </Field>
          <Button type="submit" disabled={mutations.save.isPending}>
            {t("whatsapp.kapso.saveKey")}
          </Button>
        </div>
      </form>

      {/* Step 2: Connect via Setup Link or Discover Project Numbers */}
      <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
        <WizardStepHeader
          step={2}
          done={connected}
          title={t("whatsapp.kapso.step2Title")}
          hint={t("whatsapp.kapso.step2Hint")}
        />
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t("whatsapp.kapso.billingMode")} className="min-w-52">
            {(props) => (
              <Select
                {...props}
                value={metaBillingMode}
                disabled={!hasKey}
                onChange={(event) =>
                  setMetaBillingMode(event.target.value as "customer_managed" | "partner_managed")
                }
              >
                <option value="customer_managed">{t("whatsapp.kapso.billingCustomer")}</option>
                <option value="partner_managed">{t("whatsapp.kapso.billingPartner")}</option>
              </Select>
            )}
          </Field>
          <Button
            type="button"
            variant="secondary"
            disabled={!hasKey || mutations.createSetupLink.isPending}
            loading={mutations.createSetupLink.isPending}
            onClick={generateLink}
          >
            <Sparkles className="size-4" aria-hidden />
            {t("whatsapp.kapso.createSetupLink")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!hasKey || mutations.discoverNumbers.isPending}
            loading={mutations.discoverNumbers.isPending}
            onClick={discover}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t("whatsapp.kapso.discoverNumbers")}
          </Button>
        </div>

        {connection?.setupLinkUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-600">
              {connection.setupLinkUrl}
            </span>
            <a
              href={connection.setupLinkUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
            >
              {t("whatsapp.kapso.openSetupLink")}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          </div>
        )}

        {discoveredOnce && numbers.length === 0 && (
          <p className="text-[13px] text-zinc-500">{t("whatsapp.kapso.noNumbersFound")}</p>
        )}

        {numbers.length > 0 && (
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {numbers.map((item) => {
              const selected = item.phoneNumberId === connection?.phoneNumberId;
              return (
                <li
                  key={item.phoneNumberId}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-900">
                      {[item.verifiedName, item.displayPhoneNumber].filter(Boolean).join(" · ") ||
                        item.phoneNumberId}
                    </p>
                    <p className="font-mono text-xs text-zinc-500">
                      ID: {item.phoneNumberId}
                      {item.wabaId ? ` · WABA: ${item.wabaId}` : ""}
                      {item.status ? ` · ${item.status}` : ""}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={selected && connected ? "secondary" : "primary"}
                    disabled={mutations.selectNumber.isPending}
                    onClick={() => pickNumber(item)}
                  >
                    {selected && connected
                      ? t("whatsapp.kapso.reverifyNumber")
                      : t("whatsapp.kapso.useNumber")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {connection?.phoneNumberId && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-zinc-50 px-3 py-2.5 text-[13px]">
            <div className="min-w-0">
              <p className="font-medium text-zinc-800">
                {[connection.displayName, connection.phoneNumber].filter(Boolean).join(" · ") ||
                  connection.phoneNumberId}
              </p>
              <p className="font-mono text-xs text-zinc-500">
                ID: {connection.phoneNumberId}
                {connection.wabaId ? ` · WABA: ${connection.wabaId}` : ""}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={mutations.connect.isPending}
              onClick={() =>
                mutations.connect.mutate(undefined, {
                  onSuccess: ({ connection: saved }) => {
                    if (saved?.status === "connected") toast.success(t("whatsapp.connected"));
                    else toast.error(saved?.lastError ?? t("whatsapp.notConnected"));
                  },
                  onError: (failure) => toast.error(errorMessage(t, failure)),
                })
              }
            >
              {t("whatsapp.kapso.verifyNumber")}
            </Button>
          </div>
        )}
      </div>

      {connection && (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="ghost"
            className="text-zinc-500 hover:text-red-600"
            onClick={forget}
          >
            <Trash2 className="size-4" aria-hidden />
            {t("whatsapp.remove")}
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}

function WizardStepHeader({
  step,
  done,
  title,
  hint,
}: {
  step: number;
  done: boolean;
  title: string;
  hint: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <span
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold",
          done ? "bg-emerald-100 text-emerald-700" : "bg-brand-50 text-brand-700",
        )}
      >
        {done ? <CheckCircle2 className="size-4" aria-hidden /> : step}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-900">{title}</p>
        <p className="text-[13px] text-zinc-500">{hint}</p>
      </div>
    </div>
  );
}

function KapsoManualCard({
  businessId,
  connection,
}: {
  businessId?: string;
  connection: KapsoConnection | null;
}) {
  const { t } = useTranslation();
  const mutations = useKapsoMutations(businessId);
  const confirm = useConfirm();
  const [phoneNumberId, setPhoneNumberId] = useState(connection?.phoneNumberId ?? "");
  const [wabaId, setWabaId] = useState(connection?.wabaId ?? "");
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const error = (field: string) => fieldMessage(t, field, errors[field]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const input = validate(kapsoConnectionSchema, {
      phoneNumberId,
      wabaId,
      apiKey,
      webhookSecret,
    });
    setErrors(input.errors ?? {});
    if (!input.data) return;
    if (!input.data.phoneNumberId) {
      setErrors({ phoneNumberId: "required" });
      return;
    }
    mutations.save.mutate(input.data, {
      onSuccess: () => {
        setApiKey("");
        setWebhookSecret("");
        mutations.connect.mutate(undefined, {
          onSuccess: ({ connection: saved }) => {
            if (saved?.status === "connected") toast.success(t("whatsapp.connected"));
            else toast.error(saved?.lastError ?? t("whatsapp.notConnected"));
          },
          onError: (failure) => toast.error(errorMessage(t, failure)),
        });
      },
      onError: (failure) => {
        setErrors(apiFieldErrors(failure));
        toast.error(errorMessage(t, failure));
      },
    });
  };

  const forget = async () => {
    const ok = await confirm({
      title: t("whatsapp.removeTitle"),
      description: t("whatsapp.kapso.removeBody"),
      confirmLabel: t("whatsapp.remove"),
      tone: "danger",
    });
    if (!ok) return;
    mutations.remove.mutate(undefined, {
      onSuccess: () => toast.success(t("whatsapp.removed")),
      onError: (failure) => toast.error(errorMessage(t, failure)),
    });
  };

  return (
    <SettingsCard
      title={t("whatsapp.kapso.manualTitle")}
      description={t("whatsapp.kapso.manualHint")}
      action={
        connection && (
          <Badge tone={STATUS_TONES[connection.status]}>
            {t(`whatsapp.status.${connection.status}`)}
          </Badge>
        )
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {connection?.lastError && <Alert>{connection.lastError}</Alert>}
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            label={t("whatsapp.kapso.apiKey")}
            hint={connection?.hasApiKey ? t("whatsapp.keepSaved") : t("whatsapp.kapso.apiKeyHint")}
            error={error("apiKey")}
          >
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            )}
          </Field>
          <Field label={t("whatsapp.phoneNumberId")} error={error("phoneNumberId")}>
            {(props) => (
              <Input
                {...props}
                autoComplete="off"
                value={phoneNumberId}
                onChange={(event) => setPhoneNumberId(event.target.value)}
              />
            )}
          </Field>
          <Field
            label={t("whatsapp.wabaId")}
            hint={t("whatsapp.kapso.wabaHint")}
            error={error("wabaId")}
          >
            {(props) => (
              <Input
                {...props}
                autoComplete="off"
                value={wabaId}
                onChange={(event) => setWabaId(event.target.value)}
              />
            )}
          </Field>
          <Field
            label={t("whatsapp.kapso.webhookSecret")}
            hint={
              connection?.hasWebhookSecret
                ? t("whatsapp.keepSaved")
                : t("whatsapp.kapso.webhookSecretHint")
            }
          >
            {(props) => (
              <PasswordInput
                {...props}
                autoComplete="off"
                value={webhookSecret}
                onChange={(event) => setWebhookSecret(event.target.value)}
              />
            )}
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="submit" disabled={mutations.save.isPending || mutations.connect.isPending}>
            {t("whatsapp.saveConnect")}
          </Button>
          {connection && (
            <Button
              type="button"
              variant="ghost"
              className="text-zinc-500 hover:text-red-600"
              onClick={forget}
            >
              <Trash2 className="size-4" aria-hidden />
              {t("whatsapp.remove")}
            </Button>
          )}
        </div>
      </form>
    </SettingsCard>
  );
}

function KapsoWebhookCard({
  businessId,
  connection,
}: {
  businessId?: string;
  connection: KapsoConnection;
}) {
  const { t } = useTranslation();
  const mutations = useKapsoMutations(businessId);
  return (
    <SettingsCard
      title={t("whatsapp.kapso.webhookTitle")}
      description={t("whatsapp.kapso.webhookHint")}
      action={
        <Button
          type="button"
          variant="secondary"
          disabled={
            !connection.phoneNumberId ||
            !connection.hasApiKey ||
            mutations.registerWebhook.isPending
          }
          loading={mutations.registerWebhook.isPending}
          onClick={() =>
            mutations.registerWebhook.mutate(undefined, {
              onSuccess: () => toast.success(t("whatsapp.kapso.webhookRegistered")),
              onError: (failure) => toast.error(errorMessage(t, failure)),
            })
          }
        >
          <Webhook className="size-4" aria-hidden />
          {t("whatsapp.kapso.registerWebhook")}
        </Button>
      }
    >
      <div className="space-y-3">
        <CopyField value={connection.webhookUrl} label={t("whatsapp.webhookUrl")} />
        <p className="text-[13px] text-zinc-500">
          {connection.webhookRegisteredAt
            ? t("whatsapp.kapso.webhookActiveNote")
            : t("whatsapp.kapso.webhookIdleNote")}
        </p>
      </div>
    </SettingsCard>
  );
}

function KapsoTemplatesCard({ businessId }: { businessId?: string }) {
  const { t } = useTranslation();
  const templates = useKapsoTemplates(businessId);
  const mutations = useKapsoMutations(businessId);
  const [includeAttendance, setIncludeAttendance] = useState(true);
  const [choice, setChoice] = useState("");
  const [phone, setPhone] = useState("");
  const list = templates.data?.templates ?? [];
  const approved = list.filter((item) => item.status === "APPROVED" && item.usable);
  const selected =
    approved.find((item) => `${item.name}:${item.language}` === choice) ?? approved[0];

  const prepare = () =>
    mutations.prepareTemplates.mutate(
      { includeAttendance },
      {
        onSuccess: ({ created, error }) => {
          if (error) toast.error(error);
          else toast.success(t("whatsapp.templatesSent", { count: created }));
        },
        onError: (failure) => toast.error(errorMessage(t, failure)),
      },
    );

  const sendTest = (event: FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    mutations.test.mutate(
      {
        phone,
        template: selected.name,
        language: selected.language,
        variables: testVariables(selected),
      },
      {
        onSuccess: (result) => {
          if (result.ok) toast.success(t("whatsapp.testSent"));
          else toast.error(result.error ?? t("whatsapp.testFailed"));
        },
        onError: (failure) => toast.error(errorMessage(t, failure)),
      },
    );
  };

  return (
    <SettingsCard
      title={t("whatsapp.templatesTitle")}
      description={t("whatsapp.templatesHint")}
      action={
        <Button
          type="button"
          variant="secondary"
          disabled={mutations.prepareTemplates.isPending}
          onClick={prepare}
        >
          <ListChecks className="size-4" aria-hidden />
          {t("whatsapp.prepareTemplates")}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-[13px] text-zinc-700">
        <input
          type="checkbox"
          className="size-4 rounded border-zinc-300 accent-brand-600"
          checked={includeAttendance}
          onChange={(event) => setIncludeAttendance(event.target.checked)}
        />
        {t("whatsapp.kapso.includeAttendanceTemplate")}
      </label>

      {templates.isPending ? (
        <Spinner />
      ) : templates.isError ? (
        <Alert>{errorMessage(t, templates.error)}</Alert>
      ) : templates.data.error ? (
        <Alert>
          {templates.data.error === "whatsapp_account_missing"
            ? t("whatsapp.accountMissing")
            : templates.data.error}
        </Alert>
      ) : list.length === 0 ? (
        <p className="text-sm text-zinc-500">{t("whatsapp.noTemplates")}</p>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {list.map((item) => (
            <li
              key={`${item.name}:${item.language}`}
              className="flex items-start justify-between gap-3 px-3 py-2.5"
            >
              <div className="min-w-0">
                <p className="font-mono text-[13px] text-zinc-900">
                  {item.name} <span className="text-zinc-400">· {item.language}</span>
                </p>
                <p className="mt-0.5 text-[13px] text-zinc-500">{item.body}</p>
              </div>
              <Badge tone={TEMPLATE_TONES[item.status] ?? "neutral"}>{item.status}</Badge>
            </li>
          ))}
        </ul>
      )}

      {selected && (
        <form onSubmit={sendTest} className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <Field label={t("whatsapp.testTemplate")}>
            {(props) => (
              <Select
                {...props}
                value={`${selected.name}:${selected.language}`}
                onChange={(event) => setChoice(event.target.value)}
              >
                {approved.map((item) => (
                  <option
                    key={`${item.name}:${item.language}`}
                    value={`${item.name}:${item.language}`}
                  >
                    {item.name} ({item.language})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t("whatsapp.testPhone")}>
            {(props) => (
              <Input
                {...props}
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
              />
            )}
          </Field>
          <Button
            type="submit"
            variant="secondary"
            disabled={mutations.test.isPending || !phone.trim()}
          >
            <Send className="size-4" aria-hidden />
            {t("whatsapp.sendTest")}
          </Button>
        </form>
      )}
    </SettingsCard>
  );
}
