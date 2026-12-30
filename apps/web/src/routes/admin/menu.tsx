import { currencyDigits, formatPrice, fromMinorUnits, toMinorUnits } from "@openturnly/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router";
import { BookingQr } from "../../components/booking-qr.tsx";
import { useConfirm } from "../../components/confirm.tsx";
import { Modal, PageHeader, Switch } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import {
  Alert,
  Badge,
  Button,
  Card,
  CopyField,
  Input,
  Select,
  Spinner,
  Textarea,
} from "../../components/ui.tsx";
import { ApiError, api } from "../../lib/api.ts";
import { DEFAULT_BRAND } from "../../lib/brand.ts";
import { businessPath, useBusinessImages } from "../../lib/businesses.ts";
import { errorMessage } from "../../lib/forms.ts";
import { publicUrl, useBusinessContext } from "./business.tsx";

type Choice = { id: string; name: string; priceAmount: number | null };
type Item = Choice & {
  section: string;
  photo: string;
  description: string;
  position: number;
  available: boolean;
  visible: boolean;
  productId: string | null;
  serviceId: string | null;
};
const unitKinds = ["table", "room", "booth", "equipment"] as const;
type Table = {
  id: string;
  name: string;
  locationId: string;
  active: boolean;
  capacity: number;
  kind: (typeof unitKinds)[number];
};
type Settings = { published: boolean; reservations: boolean; durationMin: number };
type Menu = {
  settings: Settings;
  items: Item[];
  products: Choice[];
  services: Choice[];
  tables: Table[];
  locations: { id: string; name: string; active: boolean }[];
  bookings: {
    id: string;
    tableId: string;
    startsAt: string;
    endsAt: string;
    party: number;
    name: string;
    phone: string;
  }[];
};
type Change = { path: string; method: "POST" | "DELETE" | "PATCH"; body?: unknown };
type Editor = { kind: "item"; value?: Item } | { kind: "table"; value?: Table };

export function MenuPage() {
  const { business } = useBusinessContext();
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const base = `/api/businesses/${business.id}/menu`;
  const url = `${publicUrl(business.slug)}/menu/view`;
  const images = useBusinessImages(business.id);
  const query = useQuery({
    queryKey: [base],
    enabled: business.menuEnabled,
    queryFn: () => api<Menu>(base),
    refetchInterval: 60000,
  });
  const [editing, setEditing] = useState<Editor>();
  const [tab, setTab] = useState<"menu" | "tables" | "upcoming">("menu");
  const save = useMutation({
    mutationFn: ({ path, method, body }: Change) => api(base + path, { method, body }),
    onSuccess: async () => {
      setEditing(undefined);
      toast.success(t("common.saved"));
      await query.refetch();
    },
    onError: (error) =>
      toast.error(
        error instanceof ApiError && error.code === "table_exists"
          ? t("restaurant.exists")
          : error instanceof ApiError && error.code === "table_in_use"
            ? t("restaurant.occupied")
            : errorMessage(t, error),
      ),
  });
  if (!business.menuEnabled) return <Navigate to={businessPath(business)} replace />;
  if (query.isPending) return <Spinner />;
  if (query.isError) return <Alert>{errorMessage(t, query.error)}</Alert>;
  const data = query.data;
  const place = (id?: string) => data.locations.find((l) => l.id === id)?.name;
  const when = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: business.timezone,
  });
  const remove = async (path: string, booking = false) => {
    const label = booking ? t("restaurant.cancel") : t("restaurant.remove");
    if (
      await confirm({
        title: label,
        description: booking ? t("restaurant.release") : t("restaurant.removeHint"),
        confirmLabel: label,
        tone: "danger",
      })
    )
      save.mutate({ method: "DELETE", path });
  };
  return (
    <>
      <PageHeader title={t("restaurant.title")} subtitle={t("restaurant.intro")} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap gap-1 border-b border-zinc-200 pb-3">
            {(["menu", "tables", "upcoming"] as const).map((key) => (
              <Button
                key={key}
                aria-pressed={tab === key}
                variant={tab === key ? "secondary" : "ghost"}
                onClick={() => setTab(key)}
              >
                {t(`restaurant.${key}`)}
              </Button>
            ))}
          </div>
          {tab !== "upcoming" && (
            <Button onClick={() => setEditing({ kind: tab === "menu" ? "item" : "table" })}>
              <Plus className="size-4" />
              {tab === "menu" ? t("restaurant.addItem") : t("restaurant.addTable")}
            </Button>
          )}
          <div className="divide-y divide-zinc-200 text-sm">
            {tab === "menu" &&
              (!data.items.length ? (
                <p>{t("restaurant.empty")}</p>
              ) : (
                data.items.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-3 py-4">
                    {item.photo && (
                      <img
                        className="size-14 rounded-lg object-cover"
                        src={item.photo}
                        alt=""
                        referrerPolicy="no-referrer"
                      />
                    )}
                    <div className="min-w-0 grow break-words">
                      <p className="text-xs text-zinc-500">
                        {item.position} · {item.section}
                      </p>
                      <p className="font-semibold">{item.name}</p>
                      {item.priceAmount === null
                        ? t("restaurant.ask")
                        : formatPrice(item.priceAmount, business.currency)}{" "}
                      {!item.visible ? (
                        <Badge>{t("restaurant.hidden")}</Badge>
                      ) : (
                        !item.available && <Badge>{t("restaurant.soldOut")}</Badge>
                      )}
                    </div>
                    <div>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => setEditing({ kind: "item", value: item })}
                      >
                        {t("common.edit")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => remove(`/items/${item.id}`)}>
                        {t("common.delete")}
                      </Button>
                    </div>
                  </div>
                ))
              ))}
            {tab === "tables" &&
              (!data.tables.length ? (
                <p>{t("restaurant.noTables")}</p>
              ) : (
                data.tables.map((table) => (
                  <div key={table.id} className="flex flex-wrap items-center gap-3 py-4">
                    <div className="min-w-0 grow break-words">
                      <strong>{table.name}</strong> · {place(table.locationId)}
                      <p>
                        {t(`restaurant.kinds.${table.kind}`)} · {t("restaurant.capacity")}{" "}
                        {table.capacity}
                      </p>
                    </div>
                    <Badge tone={table.active ? "success" : undefined}>
                      {table.active ? t("restaurant.active") : t("restaurant.inactive")}
                    </Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing({ kind: "table", value: table })}
                    >
                      {t("common.edit")}
                    </Button>
                  </div>
                ))
              ))}
            {tab === "upcoming" &&
              (!data.bookings.length ? (
                <p>{t("restaurant.noBookings")}</p>
              ) : (
                data.bookings.map((b) => {
                  const table = data.tables.find((row) => row.id === b.tableId);
                  return (
                    <div key={b.id} className="flex flex-wrap items-center gap-3 py-4">
                      <div className="min-w-0 grow break-words">
                        <strong>
                          {when.formatRange(new Date(b.startsAt), new Date(b.endsAt))}
                        </strong>
                        <p>
                          {table?.name} · {place(table?.locationId)} · {t("restaurant.party")}{" "}
                          {b.party}
                        </p>
                        <p>
                          {b.name} ·{" "}
                          <a className="underline" href={`tel:${b.phone}`}>
                            {b.phone}
                          </a>
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => remove(`/bookings/${b.id}`, true)}
                      >
                        {t("restaurant.cancel")}
                      </Button>
                    </div>
                  );
                })
              ))}
          </div>
        </div>
        <aside className="space-y-4">
          <Preferences
            key={JSON.stringify(data.settings)}
            settings={data.settings}
            pending={save.isPending}
            submit={(body) => save.mutate({ path: "", method: "PATCH", body })}
          />
          {data.settings.published && (
            <>
              <CopyField label={t("restaurant.menu")} value={url} />
              <a className="text-sm underline" href={url} target="_blank" rel="noreferrer">
                {t("restaurant.qr")}
              </a>
              <BookingQr
                url={url}
                name={business.name}
                locale={business.locale}
                posterHeading={i18n.getFixedT(business.locale)("restaurant.qr")}
                fileName={`menu-${business.slug}`}
                color={business.brandColor ?? DEFAULT_BRAND}
                logoUrl={images.list.data?.logoUrl ?? null}
              />
            </>
          )}
        </aside>
      </div>
      {editing && (
        <Modal
          open
          title={editing.kind === "item" ? t("restaurant.item") : t("restaurant.table")}
          onClose={() => setEditing(undefined)}
        >
          <form
            className="grid gap-4 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const fields = Object.fromEntries(form);
              if (editing.kind === "table") {
                save.mutate({
                  path: "/tables",
                  method: "POST",
                  body: {
                    ...fields,
                    id: editing.value?.id,
                    locationId: editing.value?.locationId ?? fields.locationId,
                    capacity: Number(fields.capacity),
                    active: form.has("active"),
                  },
                });
              } else {
                const [kind, id] = String(fields.source).split(":");
                const source =
                  kind === "product"
                    ? data.products.find((p) => p.id === id)
                    : data.services.find((s) => s.id === id);
                save.mutate({
                  path: "/items",
                  method: "POST",
                  body: {
                    ...fields,
                    id: editing.value?.id,
                    productId: kind === "product" ? id : null,
                    serviceId: kind === "service" ? id : null,
                    name: source?.name ?? fields.name,
                    priceAmount: source
                      ? source.priceAmount
                      : toMinorUnits(Number(fields.price), business.currency),
                    position: Number(fields.position),
                    available: form.has("available"),
                  },
                });
              }
            }}
          >
            {editing.kind === "item" ? (
              <ItemFields item={editing.value} data={data} currency={business.currency} />
            ) : (
              <>
                <label htmlFor="menu-table-location">
                  {t("restaurant.location")}
                  <Select
                    id="menu-table-location"
                    name="locationId"
                    required
                    disabled={!!editing.value}
                    defaultValue={editing.value?.locationId}
                  >
                    {data.locations
                      .filter((l) => l.active || l.id === editing.value?.locationId)
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                  </Select>
                </label>
                <label htmlFor="menu-table-kind">
                  {t("restaurant.kind")}
                  <Select
                    id="menu-table-kind"
                    name="kind"
                    defaultValue={editing.value?.kind ?? "table"}
                  >
                    {unitKinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(`restaurant.kinds.${kind}`)}
                      </option>
                    ))}
                  </Select>
                  <span className="text-xs text-zinc-500">{t("restaurant.kindHint")}</span>
                </label>
                <label htmlFor="menu-table-name">
                  {t("restaurant.name")}
                  <Input
                    id="menu-table-name"
                    name="name"
                    required
                    maxLength={120}
                    defaultValue={editing.value?.name}
                  />
                </label>
                <label htmlFor="menu-capacity">
                  {t("restaurant.capacity")}
                  <Input
                    id="menu-capacity"
                    name="capacity"
                    type="number"
                    required
                    min={1}
                    max={500}
                    defaultValue={editing.value?.capacity ?? 4}
                  />
                </label>
                <label>
                  <input
                    name="active"
                    type="checkbox"
                    defaultChecked={editing.value?.active ?? true}
                  />{" "}
                  {t("restaurant.active")}
                </label>
              </>
            )}
            <Button type="submit" loading={save.isPending}>
              {t("common.save")}
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}

function Preferences({
  settings,
  pending,
  submit,
}: {
  settings: Settings;
  pending: boolean;
  submit: (value: Settings) => void;
}) {
  const { t } = useTranslation();
  const [published, publish] = useState(settings.published);
  const [reservations, reserve] = useState(settings.reservations);
  return (
    <Card className="p-5">
      <form
        className="grid gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          submit({
            published,
            reservations,
            durationMin: Number(new FormData(e.currentTarget).get("duration")),
          });
        }}
      >
        <Switch
          label={t("restaurant.publish")}
          description={t("restaurant.publicHint")}
          checked={published}
          onChange={publish}
        />
        <Switch
          label={t("restaurant.bookable")}
          description={t("restaurant.hours")}
          checked={reservations}
          onChange={reserve}
        />
        <label htmlFor="menu-duration">
          {t("restaurant.duration")}
          <Input
            id="menu-duration"
            name="duration"
            type="number"
            min={15}
            max={720}
            required
            defaultValue={settings.durationMin}
          />
        </label>
        <Button type="submit" loading={pending}>
          {t("common.save")}
        </Button>
      </form>
    </Card>
  );
}

function ItemFields({ item, data, currency }: { item?: Item; data: Menu; currency: string }) {
  const { t } = useTranslation();
  const [source, setSource] = useState(
    item?.productId
      ? `product:${item.productId}`
      : item?.serviceId
        ? `service:${item.serviceId}`
        : "",
  );
  return (
    <>
      <label htmlFor="menu-source">
        {t("restaurant.source")}
        <Select
          id="menu-source"
          name="source"
          required={!!source}
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">{t("restaurant.own")}</option>
          {item && !item.visible && (
            <option
              disabled
              value={item.productId ? `product:${item.productId}` : `service:${item.serviceId}`}
            >
              {t("restaurant.hidden")}
            </option>
          )}
          {(["product", "service"] as const).map((kind) => (
            <optgroup key={kind} label={t(`restaurant.${kind}`)}>
              {(kind === "product" ? data.products : data.services).map((choice) => (
                <option key={choice.id} value={`${kind}:${choice.id}`}>
                  {choice.name} ·{" "}
                  {choice.priceAmount === null
                    ? t("restaurant.ask")
                    : formatPrice(choice.priceAmount, currency)}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </label>
      {source ? (
        <p className="text-zinc-600">{t("restaurant.sync")}</p>
      ) : (
        <>
          <label htmlFor="menu-name">
            {t("restaurant.name")}
            <Input id="menu-name" required name="name" maxLength={120} defaultValue={item?.name} />
          </label>
          <label htmlFor="menu-price">
            {t("restaurant.price")} ({currency})
            <Input
              id="menu-price"
              required
              name="price"
              type="number"
              min={0}
              step={10 ** -currencyDigits(currency)}
              defaultValue={
                item?.priceAmount != null ? fromMinorUnits(item.priceAmount, currency) : undefined
              }
            />
          </label>
        </>
      )}
      <div className="grid grid-cols-[2fr_1fr] gap-3">
        <label htmlFor="menu-section">
          {t("restaurant.section")}
          <Input
            id="menu-section"
            name="section"
            list="menu-sections"
            maxLength={120}
            required
            defaultValue={item?.section}
          />
        </label>
        <datalist id="menu-sections">
          {[...new Set(data.items.map((i) => i.section))].map((s) => (
            <option value={s} key={s} />
          ))}
        </datalist>
        <label htmlFor="menu-position">
          {t("restaurant.position")}
          <Input
            id="menu-position"
            name="position"
            type="number"
            min={0}
            max={99999}
            required
            defaultValue={item?.position ?? (data.items.at(-1)?.position ?? 0) + 1}
          />
        </label>
      </div>
      <label htmlFor="menu-description">
        {t("restaurant.description")}
        <Textarea
          id="menu-description"
          name="description"
          maxLength={1500}
          defaultValue={item?.description}
        />
      </label>
      <label htmlFor="menu-photo">
        {t("restaurant.photo")}
        <Input
          id="menu-photo"
          name="photo"
          type="url"
          pattern="https://.+"
          maxLength={2048}
          defaultValue={item?.photo}
        />
      </label>
      <label>
        <input type="checkbox" name="available" defaultChecked={item?.available ?? true} />{" "}
        {t("restaurant.available")}
      </label>
    </>
  );
}
