import {
  type ColombianProvider,
  factusPayAccountSchema,
  formatPrice,
  type PaymentResolution,
  paymentResolutionSchema,
  wompiAccountSchema,
} from "@openturnly/core";
import { CreditCard, QrCode } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../components/confirm.tsx";
import { Modal, PasswordInput, SettingsCard, Switch } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import {
  Alert,
  Badge,
  Button,
  CopyField,
  Field,
  Input,
  Select,
  Textarea,
} from "../../components/ui.tsx";
import type { PaymentAccount, UnresolvedPayment } from "../../lib/api.ts";
import {
  apiFieldErrors,
  errorMessage,
  type FieldErrors,
  fieldMessage,
  validate,
} from "../../lib/forms.ts";
import { formatDate } from "../../lib/locale.ts";
import { usePaymentAccountMutations } from "../../lib/payments.ts";

const PROVIDER_LINKS: Record<ColombianProvider, string> = {
  wompi: "https://comercios.wompi.co",
  factus_pay: "https://pay-developers.factus.com.co",
};

/** Wompi or Factus Pay: connecting it, offering it to customers and what to set up there. */
export function PaymentAccountCard({
  businessId,
  provider,
  account,
}: {
  businessId: string;
  provider: ColombianProvider;
  account: PaymentAccount | undefined;
}) {
  const { t } = useTranslation();
  const { toggle, disconnect } = usePaymentAccountMutations(businessId);
  const confirm = useConfirm();
  // Connecting again replaces the keys, for example to go from the sandbox to real payments.
  const [editing, setEditing] = useState(false);
  const name = t(`paymentAccounts.names.${provider}`);
  const Icon = provider === "wompi" ? CreditCard : QrCode;

  const remove = async () => {
    const ok = await confirm({
      title: t("paymentAccounts.disconnectTitle", { name }),
      description: t("paymentAccounts.disconnectBody"),
      confirmLabel: t("paymentSettings.disconnect"),
      tone: "danger",
    });
    if (!ok) return;
    disconnect.mutate(provider, {
      onSuccess: () => toast.success(t("paymentAccounts.disconnected", { name })),
      onError: (error) => toast.error(errorMessage(t, error)),
    });
  };

  return (
    <SettingsCard title={name} description={t(`paymentAccounts.descriptions.${provider}`)}>
      {account && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-zinc-100 text-zinc-500">
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="truncate font-medium text-zinc-900">
                  {account.accountName ?? account.accountId}
                </p>
                {account.accountName && (
                  <p className="truncate text-[13px] text-zinc-500">{account.accountId}</p>
                )}
              </div>
              <Badge tone={account.testMode ? "warning" : "success"}>
                {t(account.testMode ? "paymentSettings.test" : "paymentAccounts.real")}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setEditing((value) => !value)}>
                {t(editing ? "common.cancel" : "paymentAccounts.change")}
              </Button>
              <Button variant="secondary" loading={disconnect.isPending} onClick={remove}>
                {t("paymentSettings.disconnect")}
              </Button>
            </div>
          </div>
          <Switch
            checked={account.enabled}
            disabled={toggle.isPending}
            label={t("paymentAccounts.enabled")}
            description={t(
              account.testMode ? "paymentAccounts.enabledTestHint" : "paymentAccounts.enabledHint",
            )}
            onChange={(enabled) =>
              toggle.mutate(
                { provider, enabled },
                { onError: (error) => toast.error(errorMessage(t, error)) },
              )
            }
          />
          <div className="space-y-2">
            <p className="text-sm font-medium text-zinc-800">{t("paymentSettings.webhookTitle")}</p>
            <p className="text-[13px] text-zinc-500">
              {t(`paymentAccounts.webhookHints.${provider}`)}
            </p>
            <CopyField label={t("paymentSettings.webhook")} value={account.webhookUrl} />
            {account.webhookKey && (
              <CopyField label={t("paymentAccounts.webhookKey")} value={account.webhookKey} />
            )}
          </div>
        </>
      )}
      {(!account || editing) &&
        (provider === "wompi" ? (
          <WompiForm businessId={businessId} onDone={() => setEditing(false)} />
        ) : (
          <FactusPayForm businessId={businessId} onDone={() => setEditing(false)} />
        ))}
    </SettingsCard>
  );
}

function Guide({ provider }: { provider: ColombianProvider }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg bg-zinc-50 px-4 py-3 text-sm text-zinc-600">
      <p>{t(`paymentAccounts.guides.${provider}`)}</p>
      <a
        href={PROVIDER_LINKS[provider]}
        target="_blank"
        rel="noreferrer"
        className="mt-2 inline-block font-medium text-brand-700 hover:underline"
      >
        {t(`paymentAccounts.guideLinks.${provider}`)}
      </a>
    </div>
  );
}

const WOMPI_KEYS = ["publicKey", "privateKey", "integritySecret", "eventsSecret"] as const;
const NO_KEYS = { publicKey: "", privateKey: "", integritySecret: "", eventsSecret: "" };

function WompiForm({ businessId, onDone }: { businessId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { connectWompi } = usePaymentAccountMutations(businessId);
  const [keys, setKeys] = useState(NO_KEYS);
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = validate(wompiAccountSchema, keys);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    connectWompi.mutate(result.data, {
      onSuccess: () => {
        setKeys(NO_KEYS);
        toast.success(t("paymentAccounts.connected", { name: t("paymentAccounts.names.wompi") }));
        onDone();
      },
      onError: (error) => setErrors(apiFieldErrors(error)),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {connectWompi.isError && <Alert>{errorMessage(t, connectWompi.error)}</Alert>}
      <Guide provider="wompi" />
      <div className="grid gap-4 sm:grid-cols-2">
        {WOMPI_KEYS.map((name) => {
          const Control = name === "publicKey" ? Input : PasswordInput;
          return (
            <Field
              key={name}
              label={t(`paymentAccounts.wompi.${name}`)}
              hint={t(`paymentAccounts.wompi.${name}Hint`)}
              error={fieldMessage(t, name, errors[name])}
            >
              {(props) => (
                <Control
                  {...props}
                  autoComplete="off"
                  spellCheck={false}
                  value={keys[name]}
                  onChange={(event) => {
                    const { value } = event.target;
                    setKeys((current) => ({ ...current, [name]: value }));
                  }}
                />
              )}
            </Field>
          );
        })}
      </div>
      <Button type="submit" loading={connectWompi.isPending}>
        {t("paymentSettings.connect")}
      </Button>
    </form>
  );
}

function FactusPayForm({ businessId, onDone }: { businessId: string; onDone: () => void }) {
  const { t } = useTranslation();
  const { connectFactusPay } = usePaymentAccountMutations(businessId);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [testMode, setTestMode] = useState(true);
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = validate(factusPayAccountSchema, { email, password, testMode });
    setErrors(result.errors ?? {});
    if (!result.data) return;
    connectFactusPay.mutate(result.data, {
      onSuccess: () => {
        setPassword("");
        toast.success(
          t("paymentAccounts.connected", { name: t("paymentAccounts.names.factus_pay") }),
        );
        onDone();
      },
      onError: (error) => setErrors(apiFieldErrors(error)),
    });
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {connectFactusPay.isError && <Alert>{errorMessage(t, connectFactusPay.error)}</Alert>}
      <Guide provider="factus_pay" />
      <Field
        label={t("paymentAccounts.factus.environment")}
        hint={t("paymentAccounts.factus.environmentHint")}
      >
        {(props) => (
          <Select
            {...props}
            value={testMode ? "test" : "real"}
            onChange={(event) => setTestMode(event.target.value === "test")}
          >
            <option value="test">{t("paymentAccounts.factus.sandbox")}</option>
            <option value="real">{t("paymentAccounts.factus.production")}</option>
          </Select>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={t("paymentAccounts.factus.email")}
          error={fieldMessage(t, "email", errors.email)}
        >
          {(props) => (
            <Input
              {...props}
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={t("paymentAccounts.factus.password")}
          error={fieldMessage(t, "required", errors.password)}
        >
          {(props) => (
            <PasswordInput
              {...props}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
      </div>
      <Button type="submit" loading={connectFactusPay.isPending}>
        {t("paymentSettings.connect")}
      </Button>
    </form>
  );
}

/** Money that couldn't keep its appointment: what's waiting for the business, or what it did. */
export function UnresolvedPayments({
  businessId,
  payments,
  status,
}: {
  businessId: string;
  payments: UnresolvedPayment[];
  status: UnresolvedPayment["status"];
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState<UnresolvedPayment | null>(null);
  const shown = payments.filter((payment) => payment.status === status);
  if (shown.length === 0) return null;
  const waiting = status === "unresolved";

  return (
    <SettingsCard
      title={t(waiting ? "paymentAccounts.unresolvedTitle" : "paymentAccounts.resolvedTitle")}
      description={waiting ? t("paymentAccounts.unresolvedDescription") : undefined}
    >
      <ul className="divide-y divide-zinc-100">
        {shown.map((payment) => (
          <li
            key={payment.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-zinc-900">
                {formatPrice(payment.amount, payment.currency)} ·{" "}
                {[payment.firstName, payment.lastName].filter(Boolean).join(" ") || payment.code}
              </p>
              <p className="text-[13px] break-all text-zinc-500">
                {t(`paymentAccounts.names.${payment.provider}`)} {payment.reference}
                {payment.paidAt && ` · ${formatDate(payment.paidAt, i18n.language)}`}
                {payment.code && ` · ${t("paymentAccounts.bookingCode", { code: payment.code })}`}
              </p>
              {waiting ? (
                <p className="text-[13px] text-zinc-500">
                  {payment.reason && t(`paymentAccounts.reasons.${payment.reason}`)}{" "}
                  {[payment.phone, payment.email].filter(Boolean).join(" · ")}
                </p>
              ) : (
                <p className="text-[13px] text-zinc-500">
                  {payment.resolutionNote}
                  {payment.resolvedByName && ` · ${payment.resolvedByName}`}
                  {payment.resolvedAt && ` · ${formatDate(payment.resolvedAt, i18n.language)}`}
                </p>
              )}
            </div>
            {waiting ? (
              <Button variant="secondary" onClick={() => setOpen(payment)}>
                {t("paymentAccounts.resolve")}
              </Button>
            ) : (
              payment.resolution && (
                <Badge tone="success">
                  {t(`paymentAccounts.resolutions.${payment.resolution}`)}
                </Badge>
              )
            )}
          </li>
        ))}
      </ul>
      {open && (
        <ResolveModal businessId={businessId} payment={open} onClose={() => setOpen(null)} />
      )}
    </SettingsCard>
  );
}

function ResolveModal({
  businessId,
  payment,
  onClose,
}: {
  businessId: string;
  payment: UnresolvedPayment;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { resolve } = usePaymentAccountMutations(businessId);
  const [resolution, setResolution] = useState<PaymentResolution>("refunded");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = validate(paymentResolutionSchema, { resolution, note });
    setErrors(result.errors ?? {});
    if (!result.data) return;
    resolve.mutate(
      { id: payment.id, ...result.data },
      {
        onSuccess: () => {
          toast.success(t("paymentAccounts.resolvedToast"));
          onClose();
        },
      },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t("paymentAccounts.resolveTitle", {
        amount: formatPrice(payment.amount, payment.currency),
      })}
      description={t("paymentAccounts.resolveBody")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form="resolve-payment" loading={resolve.isPending}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id="resolve-payment" onSubmit={submit} noValidate className="space-y-4">
        {resolve.isError && <Alert>{errorMessage(t, resolve.error)}</Alert>}
        <Field
          label={t("paymentAccounts.resolution")}
          hint={t(`paymentAccounts.resolutionHints.${resolution}`)}
        >
          {(props) => (
            <Select
              {...props}
              value={resolution}
              onChange={(event) => setResolution(event.target.value as PaymentResolution)}
            >
              <option value="refunded">{t("paymentAccounts.resolutions.refunded")}</option>
              <option value="credited">{t("paymentAccounts.resolutions.credited")}</option>
            </Select>
          )}
        </Field>
        <Field
          label={t("paymentAccounts.note")}
          hint={t("paymentAccounts.noteHint")}
          error={fieldMessage(t, "required", errors.note)}
        >
          {(props) => (
            <Textarea
              {...props}
              rows={3}
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}
