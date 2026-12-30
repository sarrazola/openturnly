import {
  formatPrice,
  type MembershipCreateInput,
  type MembershipRenewInput,
  membershipCreateSchema,
  membershipRenewSchema,
  PAYMENT_METHODS,
} from "@openturnly/core";
import { Plus, RefreshCw, Ticket, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router";
import { useConfirm } from "../../components/confirm.tsx";
import { EmptyState, Modal, PageHeader, Switch } from "../../components/controls.tsx";
import { type Column, DataTable } from "../../components/data-table.tsx";
import { DateField } from "../../components/date-field.tsx";
import { MoneyInput } from "../../components/money-input.tsx";
import { toast } from "../../components/toast.tsx";
import {
  Alert,
  Badge,
  Button,
  Field,
  Input,
  Select,
  Spinner,
  Textarea,
} from "../../components/ui.tsx";
import type { CustomerSummary, Membership } from "../../lib/api.ts";
import { businessPath } from "../../lib/businesses.ts";
import { useLocations, useServices } from "../../lib/catalog.ts";
import { errorMessage, type FieldErrors, fieldMessage, validate } from "../../lib/forms.ts";
import {
  useMembershipDetail,
  useMembershipMutations,
  useMemberships,
} from "../../lib/memberships.ts";
import { useBusinessContext } from "./business.tsx";
import { CustomerPicker } from "./checkout.tsx";

type PickedCustomer = Pick<CustomerSummary, "id" | "firstName" | "lastName" | "phone" | "email">;

const STATE_TONES = {
  active: "success",
  scheduled: "brand",
  inactive: "neutral",
  expired: "neutral",
  used_up: "warning",
} as const;

export function MembershipsPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? "es";
  const { business } = useBusinessContext();
  const list = useMemberships(business.id, {}, { enabled: business.membershipsEnabled });
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (!business.membershipsEnabled) return <Navigate to={businessPath(business)} replace />;

  const formatDate = (value: string) =>
    new Intl.DateTimeFormat(language, {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${value}T12:00:00Z`));

  const newButton = (
    <Button onClick={() => setCreating(true)}>
      <Plus className="size-4" aria-hidden />
      {t("memberships.new")}
    </Button>
  );

  const columns: Column<Membership>[] = [
    {
      key: "name",
      header: t("memberships.colName"),
      cell: (item) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-zinc-900">{item.name}</div>
          <div className="truncate text-[13px] text-zinc-500">
            {item.service?.name ?? item.serviceName}
          </div>
        </div>
      ),
    },
    {
      key: "customer",
      header: t("memberships.colCustomer"),
      cell: (item) => (
        <div className="min-w-0">
          <div className="truncate text-zinc-900">
            {item.customer.firstName} {item.customer.lastName}
          </div>
          {(item.customer.phone || item.customer.email) && (
            <div className="truncate text-[13px] text-zinc-500">
              {item.customer.phone ?? item.customer.email}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "balance",
      header: t("memberships.colBalance"),
      className: "whitespace-nowrap",
      cell: (item) => (
        <span className="font-medium text-zinc-800 tabular-nums">
          {t("memberships.sessionsOf", {
            remaining: item.sessionsRemaining,
            granted: item.sessionsGranted,
          })}
        </span>
      ),
    },
    {
      key: "validity",
      header: t("memberships.colValidity"),
      className: "hidden md:table-cell whitespace-nowrap",
      cell: (item) => (
        <span className="text-zinc-600 tabular-nums">
          {item.validUntil
            ? t("memberships.until", { date: formatDate(item.validUntil) })
            : t("memberships.noExpiry")}
        </span>
      ),
    },
    {
      key: "state",
      header: t("memberships.colState"),
      cell: (item) => (
        <Badge tone={STATE_TONES[item.state]}>{t(`memberships.states.${item.state}`)}</Badge>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("memberships.title")}
        subtitle={t("memberships.subtitle")}
        actions={newButton}
      />
      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <Alert>{errorMessage(t, list.error)}</Alert>
      ) : list.data.length === 0 ? (
        <EmptyState
          icon={<Ticket className="size-5" aria-hidden />}
          title={t("memberships.emptyTitle")}
          body={t("memberships.emptyBody")}
          action={newButton}
        />
      ) : (
        <DataTable
          columns={columns}
          rows={list.data}
          rowKey={(item) => item.id}
          onRowClick={(item) => setSelectedId(item.id)}
          searchPlaceholder={t("memberships.search")}
          matches={(item, query) =>
            `${item.name} ${item.serviceName} ${item.customer.firstName} ${item.customer.lastName} ${item.note ?? ""}`
              .toLowerCase()
              .includes(query)
          }
          empty={t("memberships.emptyTitle")}
        />
      )}
      {creating && <NewMembershipModal onClose={() => setCreating(false)} />}
      {selectedId && (
        <MembershipDetailModal membershipId={selectedId} onClose={() => setSelectedId(null)} />
      )}
    </>
  );
}

function NewMembershipModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? "es";
  const { business } = useBusinessContext();
  const services = (useServices(business.id).data ?? []).filter((service) => service.active);
  const locations = (useLocations(business.id).data ?? []).filter((location) => location.active);
  const { create } = useMembershipMutations(business.id);

  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [serviceId, setServiceId] = useState(services[0]?.id ?? "");
  const effectiveServiceId = services.some((s) => s.id === serviceId)
    ? serviceId
    : (services[0]?.id ?? "");
  const [name, setName] = useState("");
  const [sessionsTotal, setSessionsTotal] = useState("5");
  const [priceAmount, setPriceAmount] = useState(0);
  const [validFrom, setValidFrom] = useState<string | null>(null);
  const [validUntil, setValidUntil] = useState<string | null>(null);
  const [paidWith, setPaidWith] = useState<string>("cash");
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const dateLabels = {
    previous: t("agenda.previous"),
    next: t("agenda.next"),
    clear: t("memberships.noLimit"),
  };

  const submit = () => {
    const values: MembershipCreateInput = {
      customerId: customer?.id ?? "",
      serviceId: effectiveServiceId,
      name: name.trim() || undefined,
      sessionsTotal: Number(sessionsTotal) || 0,
      priceAmount,
      validFrom,
      validUntil,
      paidWith: paidWith === "courtesy" ? null : (paidWith as (typeof PAYMENT_METHODS)[number]),
      ...(locationId ? { locationId } : {}),
      note: note.trim() || undefined,
    };
    const result = validate(membershipCreateSchema, values);
    setErrors(result.errors ?? {});
    if (!result.data) return;
    create.mutate(values, {
      onSuccess: () => {
        toast.success(t("memberships.created"));
        onClose();
      },
      onError: (error) => toast.error(errorMessage(t, error)),
    });
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={t("memberships.new")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={submit}
            loading={create.isPending}
            disabled={!customer || !effectiveServiceId}
          >
            {paidWith !== "courtesy" && priceAmount > 0
              ? t("memberships.sell", { amount: formatPrice(priceAmount, business.currency) })
              : t("common.save")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <CustomerPicker value={customer} onChange={setCustomer} />
        <Field label={t("booking.service")} error={fieldMessage(t, "serviceId", errors.serviceId)}>
          {(props) => (
            <Select
              {...props}
              value={effectiveServiceId}
              onChange={(event) => setServiceId(event.target.value)}
            >
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("memberships.name")} optional>
          {(props) => (
            <Input
              {...props}
              placeholder={t("memberships.namePlaceholder")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={t("memberships.sessions")}
          error={fieldMessage(t, "sessionsTotal", errors.sessionsTotal)}
        >
          {(props) => (
            <Input
              {...props}
              type="number"
              min={1}
              max={500}
              value={sessionsTotal}
              onChange={(event) => setSessionsTotal(event.target.value)}
            />
          )}
        </Field>
        <Field
          label={t("memberships.price")}
          error={fieldMessage(t, "priceAmount", errors.priceAmount)}
        >
          {(props) => (
            <MoneyInput
              id={props.id}
              currency={business.currency}
              value={priceAmount}
              onChange={setPriceAmount}
            />
          )}
        </Field>
        <Field label={t("memberships.validFrom")} optional>
          {() => (
            <DateField
              value={validFrom}
              onChange={setValidFrom}
              locale={language}
              labels={dateLabels}
              placeholder={t("memberships.noLimit")}
            />
          )}
        </Field>
        <Field
          label={t("memberships.validUntil")}
          optional
          error={fieldMessage(t, "validUntil", errors.validUntil)}
        >
          {() => (
            <DateField
              value={validUntil}
              onChange={setValidUntil}
              locale={language}
              labels={dateLabels}
              placeholder={t("memberships.noLimit")}
            />
          )}
        </Field>
        <Field label={t("memberships.payment")}>
          {(props) => (
            <Select
              {...props}
              value={paidWith}
              onChange={(event) => setPaidWith(event.target.value)}
            >
              {PAYMENT_METHODS.map((method) => (
                <option key={method} value={method}>
                  {t(`payments.${method}`)}
                </option>
              ))}
              <option value="courtesy">{t("memberships.courtesy")}</option>
            </Select>
          )}
        </Field>
        {paidWith !== "courtesy" && locations.length > 1 && (
          <Field label={t("locations.pick")}>
            {(props) => (
              <Select
                {...props}
                value={locationId}
                onChange={(event) => setLocationId(event.target.value)}
              >
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="sm:col-span-2">
          <Field label={t("memberships.note")} optional>
            {(props) => (
              <Textarea
                {...props}
                rows={2}
                className="min-h-0"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
        </div>
      </div>
    </Modal>
  );
}

function MembershipDetailModal({
  membershipId,
  onClose,
}: {
  membershipId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? "es";
  const { business } = useBusinessContext();
  const confirm = useConfirm();
  const detail = useMembershipDetail(business.id, membershipId);
  const locations = (useLocations(business.id).data ?? []).filter((location) => location.active);
  const { update, renew, redeem, voidRedemption, remove } = useMembershipMutations(business.id);

  const [mode, setMode] = useState<"edit" | "renew" | "redeem">("edit");
  const [initialized, setInitialized] = useState(false);
  const [active, setActive] = useState(true);
  const [name, setName] = useState("");
  const [validFrom, setValidFrom] = useState<string | null>(null);
  const [validUntil, setValidUntil] = useState<string | null>(null);
  const [note, setNote] = useState("");

  // Renew state
  const [renewSessions, setRenewSessions] = useState("5");
  const [renewPrice, setRenewPrice] = useState(0);
  const [renewValidUntil, setRenewValidUntil] = useState<string | null>(null);
  const [renewPaidWith, setRenewPaidWith] = useState<string>("cash");
  const [renewLocationId, setRenewLocationId] = useState(locations[0]?.id ?? "");
  const [renewNote, setRenewNote] = useState("");
  const [renewErrors, setRenewErrors] = useState<FieldErrors>({});

  // Redeem state
  const [redeemNote, setRedeemNote] = useState("");

  const item = detail.data?.membership;
  if (item && !initialized) {
    setInitialized(true);
    setActive(item.active);
    setName(item.name);
    setValidFrom(item.validFrom);
    setValidUntil(item.validUntil);
    setNote(item.note ?? "");
    setRenewSessions(String(item.sessionsTotal));
    setRenewPrice(item.priceAmount);
    setRenewValidUntil(item.validUntil);
  }

  const money = (amount: number) => formatPrice(amount, business.currency);
  const localDate = new Intl.DateTimeFormat(language, {
    timeZone: business.timezone,
    dateStyle: "medium",
  });
  const dateLabels = {
    previous: t("agenda.previous"),
    next: t("agenda.next"),
    clear: t("memberships.noLimit"),
  };

  const saveEdit = () => {
    if (!item) return;
    update.mutate(
      {
        id: item.id,
        active,
        name: name.trim() || item.name,
        validFrom,
        validUntil,
        note: note.trim() || null,
      },
      {
        onSuccess: () => toast.success(t("common.saved")),
        onError: (error) => toast.error(errorMessage(t, error)),
      },
    );
  };

  const submitRenew = () => {
    if (!item) return;
    const values: MembershipRenewInput = {
      sessions: Number(renewSessions) || 0,
      priceAmount: renewPrice,
      validUntil: renewValidUntil,
      paidWith:
        renewPaidWith === "courtesy" ? null : (renewPaidWith as (typeof PAYMENT_METHODS)[number]),
      ...(renewLocationId ? { locationId: renewLocationId } : {}),
      note: renewNote.trim() || undefined,
    };
    const result = validate(membershipRenewSchema, values);
    setRenewErrors(result.errors ?? {});
    if (!result.data) return;
    renew.mutate(
      { id: item.id, ...values },
      {
        onSuccess: () => {
          toast.success(t("memberships.renewed"));
          setRenewNote("");
          setMode("edit");
          setInitialized(false);
        },
        onError: (error) => toast.error(errorMessage(t, error)),
      },
    );
  };

  const submitRedeem = () => {
    if (!item) return;
    redeem.mutate(
      { id: item.id, note: redeemNote.trim() || undefined },
      {
        onSuccess: () => {
          toast.success(t("memberships.redeemed"));
          setRedeemNote("");
          setMode("edit");
        },
        onError: (error) => toast.error(errorMessage(t, error)),
      },
    );
  };

  const deleteMembership = async () => {
    if (!item) return;
    if (
      !(await confirm({
        title: t("memberships.deleteTitle"),
        description: t("memberships.deleteHint"),
        confirmLabel: t("common.delete"),
        tone: "danger",
      }))
    ) {
      return;
    }
    remove.mutate(item.id, {
      onSuccess: () => {
        toast.success(t("memberships.deleted"));
        onClose();
      },
      onError: (error) => toast.error(errorMessage(t, error)),
    });
  };

  return (
    <Modal
      open
      wide="xl"
      onClose={onClose}
      title={item?.name ?? t("memberships.title")}
      description={
        item
          ? `${item.customer.firstName} ${item.customer.lastName} · ${item.service?.name ?? item.serviceName}`
          : undefined
      }
      footer={
        <>
          {item && (
            <Button
              variant="ghost"
              className="mr-auto text-red-600 hover:bg-red-50 hover:text-red-700"
              loading={remove.isPending}
              onClick={deleteMembership}
            >
              <Trash2 className="size-4" aria-hidden />
              {t("common.delete")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
          {mode === "edit" && item && (
            <Button loading={update.isPending} onClick={saveEdit}>
              {t("common.save")}
            </Button>
          )}
        </>
      }
    >
      {detail.isPending || !item ? (
        <Spinner />
      ) : detail.isError ? (
        <Alert>{errorMessage(t, detail.error)}</Alert>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-zinc-50 p-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold text-zinc-900 tabular-nums">
                  {t("memberships.sessionsOf", {
                    remaining: item.sessionsRemaining,
                    granted: item.sessionsGranted,
                  })}
                </span>
                <Badge tone={STATE_TONES[item.state]}>
                  {t(`memberships.states.${item.state}`)}
                </Badge>
              </div>
              <p className="mt-0.5 text-[13px] text-zinc-500">
                {item.validUntil
                  ? t("memberships.until", { date: item.validUntil })
                  : t("memberships.noExpiry")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={mode === "redeem" ? "primary" : "secondary"}
                size="sm"
                disabled={item.state !== "active"}
                onClick={() => setMode(mode === "redeem" ? "edit" : "redeem")}
              >
                <Ticket className="size-4" aria-hidden />
                {t("memberships.redeem")}
              </Button>
              <Button
                variant={mode === "renew" ? "primary" : "secondary"}
                size="sm"
                onClick={() => setMode(mode === "renew" ? "edit" : "renew")}
              >
                <RefreshCw className="size-4" aria-hidden />
                {t("memberships.renew")}
              </Button>
            </div>
          </div>

          {mode === "redeem" && (
            <div className="space-y-3 rounded-xl border border-brand-200 bg-brand-50/30 p-4">
              <p className="text-sm font-medium text-zinc-900">{t("memberships.redeem")}</p>
              <p className="text-[13px] text-zinc-600">{t("memberships.redeemHint")}</p>
              <Field label={t("memberships.redeemNote")} optional>
                {(props) => (
                  <Input
                    {...props}
                    value={redeemNote}
                    onChange={(event) => setRedeemNote(event.target.value)}
                  />
                )}
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setMode("edit")}>
                  {t("common.cancel")}
                </Button>
                <Button size="sm" loading={redeem.isPending} onClick={submitRedeem}>
                  {t("memberships.redeem")}
                </Button>
              </div>
            </div>
          )}

          {mode === "renew" && (
            <div className="space-y-3 rounded-xl border border-brand-200 bg-brand-50/30 p-4">
              <div>
                <p className="text-sm font-medium text-zinc-900">{t("memberships.renew")}</p>
                <p className="text-[13px] text-zinc-600">{t("memberships.renewHint")}</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label={t("memberships.renewSessions")}
                  error={fieldMessage(t, "sessions", renewErrors.sessions)}
                >
                  {(props) => (
                    <Input
                      {...props}
                      type="number"
                      min={1}
                      max={500}
                      value={renewSessions}
                      onChange={(event) => setRenewSessions(event.target.value)}
                    />
                  )}
                </Field>
                <Field
                  label={t("memberships.renewPrice")}
                  error={fieldMessage(t, "priceAmount", renewErrors.priceAmount)}
                >
                  {(props) => (
                    <MoneyInput
                      id={props.id}
                      currency={business.currency}
                      value={renewPrice}
                      onChange={setRenewPrice}
                    />
                  )}
                </Field>
                <Field
                  label={t("memberships.renewValidUntil")}
                  optional
                  error={fieldMessage(t, "validUntil", renewErrors.validUntil)}
                >
                  {() => (
                    <DateField
                      value={renewValidUntil}
                      onChange={setRenewValidUntil}
                      locale={language}
                      labels={dateLabels}
                      placeholder={t("memberships.noLimit")}
                    />
                  )}
                </Field>
                <Field label={t("memberships.payment")}>
                  {(props) => (
                    <Select
                      {...props}
                      value={renewPaidWith}
                      onChange={(event) => setRenewPaidWith(event.target.value)}
                    >
                      {PAYMENT_METHODS.map((method) => (
                        <option key={method} value={method}>
                          {t(`payments.${method}`)}
                        </option>
                      ))}
                      <option value="courtesy">{t("memberships.courtesy")}</option>
                    </Select>
                  )}
                </Field>
                {renewPaidWith !== "courtesy" && locations.length > 1 && (
                  <Field label={t("locations.pick")}>
                    {(props) => (
                      <Select
                        {...props}
                        value={renewLocationId}
                        onChange={(event) => setRenewLocationId(event.target.value)}
                      >
                        {locations.map((location) => (
                          <option key={location.id} value={location.id}>
                            {location.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
                <div className="sm:col-span-2">
                  <Field label={t("memberships.note")} optional>
                    {(props) => (
                      <Input
                        {...props}
                        value={renewNote}
                        onChange={(event) => setRenewNote(event.target.value)}
                      />
                    )}
                  </Field>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setMode("edit")}>
                  {t("common.cancel")}
                </Button>
                <Button size="sm" loading={renew.isPending} onClick={submitRenew}>
                  {renewPaidWith !== "courtesy" && renewPrice > 0
                    ? t("memberships.renewAction", { amount: money(renewPrice) })
                    : t("memberships.renewConfirm")}
                </Button>
              </div>
            </div>
          )}

          {mode === "edit" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Switch
                  label={t("memberships.active")}
                  description={t("memberships.activeHint")}
                  checked={active}
                  onChange={setActive}
                />
              </div>
              <div className="sm:col-span-2">
                <Field label={t("memberships.name")}>
                  {(props) => (
                    <Input
                      {...props}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Field label={t("memberships.validFrom")} optional>
                {() => (
                  <DateField
                    value={validFrom}
                    onChange={setValidFrom}
                    locale={language}
                    labels={dateLabels}
                    placeholder={t("memberships.noLimit")}
                  />
                )}
              </Field>
              <Field label={t("memberships.validUntil")} optional>
                {() => (
                  <DateField
                    value={validUntil}
                    onChange={setValidUntil}
                    locale={language}
                    labels={dateLabels}
                    placeholder={t("memberships.noLimit")}
                  />
                )}
              </Field>
              <div className="sm:col-span-2">
                <Field label={t("memberships.note")} optional>
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={2}
                      className="min-h-0"
                      value={note}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  )}
                </Field>
              </div>
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <section className="space-y-2">
              <h3 className="text-sm font-medium text-zinc-800">{t("memberships.grantsTitle")}</h3>
              <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                {detail.data.grants.map((grant) => (
                  <li key={grant.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-900">
                        {grant.kind === "initial"
                          ? t("memberships.grantInitial")
                          : t("memberships.grantRenewal")}{" "}
                        · +{grant.sessions}
                      </p>
                      <p className="text-xs text-zinc-500">
                        {localDate.format(new Date(grant.createdAt))}
                        {grant.saleNumber !== null
                          ? ` · ${
                              grant.saleStatus === "void"
                                ? t("memberships.saleVoid", { number: grant.saleNumber })
                                : t("memberships.saleRef", { number: grant.saleNumber })
                            }`
                          : ""}
                      </p>
                    </div>
                    <span className="shrink-0 font-medium text-zinc-700 tabular-nums">
                      {grant.saleId ? money(grant.amount) : t("memberships.courtesy")}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-medium text-zinc-800">
                {t("memberships.redemptionsTitle")}
              </h3>
              {detail.data.redemptions.length === 0 ? (
                <p className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center text-sm text-zinc-500">
                  {t("memberships.noRedemptions")}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {detail.data.redemptions.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-zinc-900">
                            {entry.appointmentCode
                              ? t("memberships.appointmentRef", { code: entry.appointmentCode })
                              : entry.saleNumber !== null
                                ? t("memberships.saleRef", { number: entry.saleNumber })
                                : t("memberships.directRedemption")}
                          </span>
                          {entry.status === "void" && (
                            <Badge tone="neutral">{t("memberships.voidedBadge")}</Badge>
                          )}
                        </div>
                        <p className="text-xs text-zinc-500">
                          {localDate.format(new Date(entry.createdAt))}
                          {entry.note ? ` · ${entry.note}` : ""}
                        </p>
                      </div>
                      {entry.status === "active" && !entry.saleId && (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={voidRedemption.isPending}
                          onClick={async () => {
                            if (
                              await confirm({
                                title: t("memberships.voidRedemptionTitle"),
                                description: t("memberships.voidRedemptionHint"),
                                confirmLabel: t("memberships.voidRedemption"),
                                tone: "danger",
                              })
                            ) {
                              voidRedemption.mutate(
                                { id: item.id, redemptionId: entry.id },
                                {
                                  onSuccess: () => toast.success(t("memberships.redemptionVoided")),
                                  onError: (error) => toast.error(errorMessage(t, error)),
                                },
                              );
                            }
                          }}
                        >
                          {t("memberships.voidRedemption")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}
    </Modal>
  );
}
