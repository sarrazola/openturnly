import { formatPhone, instantToZoned, todayIn } from "@openturnly/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ListOrdered, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router";
import { useConfirm } from "../../components/confirm.tsx";
import { EmptyState, Modal, PageHeader, Switch } from "../../components/controls.tsx";
import { PhoneInput } from "../../components/phone-input.tsx";
import { toast } from "../../components/toast.tsx";
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from "../../components/ui.tsx";
import { api, type CustomerSummary } from "../../lib/api.ts";
import { businessPath } from "../../lib/businesses.ts";
import {
  businessKeys,
  useCreateAppointment,
  useLocations,
  useNewAppointmentSlots,
  useServices,
} from "../../lib/catalog.ts";
import { errorMessage } from "../../lib/forms.ts";
import { useBusinessContext } from "./business.tsx";
import { CustomerPicker } from "./checkout.tsx";

type WaitingCustomer = Pick<CustomerSummary, "id" | "firstName" | "lastName" | "phone" | "email">;
type Entry = Omit<WaitingCustomer, "id"> & {
  id: string;
  customerId: string;
  serviceId: string;
  service: string;
  locationId: string;
  earliest: string;
  latest: string;
  walkIn: boolean;
  createdAt: string;
};

export function WaitingListPage() {
  const { business } = useBusinessContext();
  const { t } = useTranslation();
  const [date, setDate] = useState(() => todayIn(business.timezone));
  const [adding, setAdding] = useState(false);
  const { base, keys } = businessKeys(business.id);
  const client = useQueryClient();
  const locations = useLocations(business.id);
  const list = useQuery({
    queryKey: ["businesses", business.id, "waiting-list", date],
    enabled: business.waitingListEnabled && Boolean(date),
    queryFn: async () =>
      (await api<{ entries: Entry[] }>(`${base}/waiting-list?date=${date}`)).entries,
    refetchInterval: 60_000,
  });
  const refresh = () => {
    void list.refetch();
    void client.invalidateQueries({ queryKey: [...keys.appointments, "slots"] });
  };
  if (!business.waitingListEnabled) return <Navigate to={businessPath(business)} replace />;
  return (
    <>
      <PageHeader
        title={t("waiting.title")}
        subtitle={t("waiting.description")}
        actions={
          <Button
            disabled={!date || date < todayIn(business.timezone)}
            onClick={() => setAdding(true)}
          >
            <Plus className="size-4" aria-hidden />
            {t("waiting.add")}
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <Field label={t("waiting.date")}>
          {(props) => (
            <Input
              {...props}
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value || todayIn(business.timezone))}
            />
          )}
        </Field>
        <Button variant="secondary" loading={list.isFetching} onClick={refresh}>
          <RefreshCw aria-hidden className="size-4" />
          {t("waiting.refresh")}
        </Button>
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <Alert>{errorMessage(t, list.error)}</Alert>
      ) : list.data.length === 0 ? (
        <EmptyState icon={<ListOrdered className="size-5" />} title={t("waiting.empty")} />
      ) : (
        <Card>
          <ol className="divide-y divide-zinc-100">
            {list.data.map((entry, index) => (
              <WaitingRow
                key={entry.id}
                entry={entry}
                position={index + 1}
                date={date}
                place={locations.data?.find((place) => place.id === entry.locationId)?.name}
                refresh={refresh}
              />
            ))}
          </ol>
        </Card>
      )}
      {adding && <AddEntry date={date} close={() => setAdding(false)} refresh={refresh} />}
    </>
  );
}

function WaitingRow({
  entry,
  position,
  date,
  place,
  refresh,
}: {
  entry: Entry;
  position: number;
  date: string;
  place?: string;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const { business } = useBusinessContext();
  const { base } = businessKeys(business.id);
  const confirm = useConfirm();
  const [selected, setSelected] = useState("");
  const slots = useNewAppointmentSlots(business.id, entry.locationId, entry.serviceId, date, true);
  const now = instantToZoned(Date.now(), business.timezone);
  const times = (slots.data ?? [])
    .map((slot) => slot.time)
    .filter(
      (time) =>
        time >= entry.earliest &&
        time <= entry.latest &&
        (date > now.date || (date === now.date && time > now.time)),
    );
  const time = times.includes(selected) ? selected : times[0];
  const create = useCreateAppointment(business.id);
  const remove = useMutation({
    mutationFn: () => api(`${base}/waiting-list/${entry.id}`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (error) => toast.error(errorMessage(t, error)),
  });
  const book = () => {
    if (!time) return;
    create.mutate(
      {
        waitingId: entry.id,
        customerId: entry.customerId,
        locationId: entry.locationId,
        serviceId: entry.serviceId,
        resourceId: null,
        date,
        time,
      },
      {
        onSuccess: () => {
          toast.success(t("waiting.booked"));
          refresh();
        },
        onError: (error) => {
          toast.error(errorMessage(t, error));
          refresh();
        },
      },
    );
  };
  return (
    <li className="flex flex-wrap items-center gap-4 p-4">
      <span className="w-6 text-center text-sm font-semibold text-zinc-400 tabular-nums">
        {position}
      </span>
      <div className="min-w-40 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {entry.firstName} {entry.lastName}
          {entry.walkIn && <Badge tone="success">{t("waiting.walkIn")}</Badge>}
        </div>
        <p className="mt-1 text-sm text-zinc-700">
          {entry.service} · {place}
        </p>
        <p className="text-xs text-zinc-500">
          {entry.phone ? formatPhone(entry.phone) : entry.email} ·{" "}
          {entry.walkIn
            ? t("waiting.waitingSince", {
                time: instantToZoned(Date.parse(entry.createdAt), business.timezone).time,
              })
            : `${entry.earliest} – ${entry.latest}`}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {slots.isPending ? (
          <Spinner />
        ) : slots.isError ? (
          <Alert>{errorMessage(t, slots.error)}</Alert>
        ) : time ? (
          <>
            <Select
              aria-label={t("waiting.available")}
              className="w-auto"
              value={time}
              onChange={(event) => setSelected(event.target.value)}
            >
              {times.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
            <Button disabled={remove.isPending} loading={create.isPending} onClick={book}>
              {t("waiting.book")}
            </Button>
          </>
        ) : (
          <span className="text-sm text-zinc-500">{t("waiting.noSlots")}</span>
        )}
        <Button
          variant="ghost"
          loading={remove.isPending}
          disabled={create.isPending}
          onClick={async () => {
            if (
              await confirm({
                title: t("waiting.removeTitle"),
                description: t("waiting.removeHint"),
                confirmLabel: t("waiting.remove"),
                tone: "danger",
              })
            )
              remove.mutate();
          }}
        >
          {t("waiting.remove")}
        </Button>
      </div>
    </li>
  );
}

function AddEntry({
  date,
  close,
  refresh,
}: {
  date: string;
  close: () => void;
  refresh: () => void;
}) {
  const { business } = useBusinessContext();
  const { t, i18n } = useTranslation();
  const { base } = businessKeys(business.id);
  const client = useQueryClient();
  const places = (useLocations(business.id).data ?? []).filter((p) => p.active);
  const [placeId, setPlaceId] = useState("");
  const place = places.find((p) => p.id === placeId) ?? places[0];
  const services = (useServices(business.id).data ?? []).filter(
    (s) => s.active && place?.serviceIds.includes(s.id),
  );
  const [picked, setPicked] = useState("");
  const serviceId = services.find((s) => s.id === picked)?.id ?? services[0]?.id;
  const [walkIn, setWalkIn] = useState(false);
  const [earliest, setEarliest] = useState("08:00");
  const [latest, setLatest] = useState("18:00");
  const [customer, setCustomer] = useState<WaitingCustomer | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/waiting-list`, {
        method: "POST",
        body: {
          serviceId,
          locationId: place?.id,
          date,
          walkIn,
          earliest: walkIn ? "00:00" : earliest,
          latest: walkIn ? "23:59" : latest,
          ...(isNew ? { customer: { firstName, lastName, phone } } : { customerId: customer?.id }),
        },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["businesses", business.id, "customers"] });
      refresh();
      close();
    },
    onError: (error) => toast.error(errorMessage(t, error)),
  });
  return (
    <Modal
      open
      onClose={close}
      title={t("waiting.add")}
      description={date}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            loading={save.isPending}
            disabled={
              !serviceId ||
              (!walkIn && (!earliest || !latest || earliest > latest)) ||
              (isNew ? !firstName.trim() || !lastName.trim() || !phone : !customer)
            }
            onClick={() => save.mutate()}
          >
            {t("waiting.add")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {isNew ? (
          <>
            <Field label={t("booking.firstName")}>
              {(props) => (
                <Input
                  {...props}
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              )}
            </Field>
            <Field label={t("booking.lastName")}>
              {(props) => (
                <Input {...props} value={lastName} onChange={(e) => setLastName(e.target.value)} />
              )}
            </Field>
            <div className="sm:col-span-2">
              <Field label={t("booking.phone")}>
                {(props) => (
                  <PhoneInput
                    id={props.id}
                    value={phone}
                    onChange={setPhone}
                    defaultCountry={business.country}
                    locale={i18n.resolvedLanguage ?? "es"}
                    searchPlaceholder={t("booking.searchCountry")}
                  />
                )}
              </Field>
            </div>
          </>
        ) : (
          <CustomerPicker value={customer} onChange={setCustomer} />
        )}
        <Button
          className="justify-self-start sm:col-span-2"
          variant="secondary"
          size="sm"
          onClick={() => setIsNew(!isNew)}
        >
          {isNew ? t("waiting.existing") : t("waiting.newCustomer")}
        </Button>
        <Field label={t("locations.pick")}>
          {(props) => (
            <Select {...props} value={place?.id ?? ""} onChange={(e) => setPlaceId(e.target.value)}>
              {places.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t("booking.service")}>
          {(props) => (
            <Select {...props} value={serviceId ?? ""} onChange={(e) => setPicked(e.target.value)}>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {date === todayIn(business.timezone) && (
          <div className="sm:col-span-2">
            <Switch
              label={t("waiting.walkIn")}
              description={t("waiting.walkInHint")}
              checked={walkIn}
              onChange={setWalkIn}
            />
          </div>
        )}
        {!walkIn && (
          <>
            <Field label={t("waiting.from")}>
              {(props) => (
                <Input
                  {...props}
                  type="time"
                  value={earliest}
                  onChange={(e) => setEarliest(e.target.value)}
                />
              )}
            </Field>
            <Field label={t("waiting.until")}>
              {(props) => (
                <Input
                  {...props}
                  type="time"
                  value={latest}
                  onChange={(e) => setLatest(e.target.value)}
                />
              )}
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
