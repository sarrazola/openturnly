import { addDays, formatPrice, type PageTheme, todayIn } from "@openturnly/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarDays, CheckCircle2, Globe, MapPin, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { BookingBackdrop } from "../components/booking-backdrop.tsx";
import { Modal } from "../components/controls.tsx";
import { Alert, Badge, Button, Input, Select, Spinner } from "../components/ui.tsx";
import { ApiError, api } from "../lib/api.ts";
import { brandStyle, DEFAULT_BRAND, darkEnough } from "../lib/brand.ts";
import { cn } from "../lib/cn.ts";
import { formatDay } from "../lib/format.ts";
import { errorMessage } from "../lib/forms.ts";
import { useBookingProof } from "../lib/proof.ts";
import { useTabBrand } from "../lib/tab-brand.ts";

type Dish = {
  section: string;
  name: string;
  description: string;
  photo: string;
  priceAmount: number | null;
  available: boolean;
};
type Menu = {
  name: string;
  locale: string;
  currency: string;
  timezone: string;
  brandColor: string | null;
  pageTheme: PageTheme;
  logoUrl: string | null;
  coverUrl: string | null;
  description: string | null;
  address: string | null;
  maxAdvanceDays: number;
  durationMin: number;
  items: Dish[];
  locations: {
    id: string;
    name: string;
    address: string | null;
    tables: boolean;
    units: {
      id: string;
      name: string;
      kind: "room" | "booth" | "equipment";
      capacity: number;
    }[];
  }[];
};

export function PublicMenu() {
  const { slug = "" } = useParams();
  const { i18n } = useTranslation();
  const base = `/api/public/businesses/${encodeURIComponent(slug)}/menu`;
  const query = useQuery({ queryKey: [base], queryFn: () => api<Menu>(base), retry: false });
  const [booking, setBooking] = useState(false);
  const [language, setLanguage] = useState<string>();
  const menu = query.data;
  const locale = language ?? menu?.locale ?? i18n.resolvedLanguage ?? "es";
  const t = i18n.getFixedT(locale);
  useTabBrand(
    menu ? `${t("restaurant.menu")} · ${menu.name}` : t("restaurant.menu"),
    menu?.logoUrl,
  );
  if (query.isPending) return <Spinner />;
  if (!menu || query.isError)
    return (
      <main className="mx-auto max-w-xl p-6">
        <Alert>{t("restaurant.unavailable")}</Alert>
      </main>
    );
  return (
    <div
      className="relative isolate min-h-dvh sm:px-6 sm:py-9"
      style={brandStyle(menu.brandColor)}
      lang={locale}
    >
      <BookingBackdrop fixed theme={menu.pageTheme} coverUrl={menu.coverUrl} />
      <main className="mx-auto min-h-dvh max-w-5xl overflow-clip bg-white text-zinc-900 sm:min-h-0 sm:rounded-3xl sm:shadow-xl sm:shadow-black/10">
        <header className="relative isolate flex min-h-60 flex-col justify-between gap-6 overflow-hidden bg-brand-900 p-5 text-white sm:min-h-72 sm:gap-12 sm:px-10 sm:py-8">
          {menu.coverUrl ? (
            <>
              <img
                src={menu.coverUrl}
                alt=""
                className="absolute inset-0 -z-20 size-full object-cover"
              />
              <div className="absolute inset-0 -z-10 bg-linear-to-t from-black/85 via-black/55 to-black/15" />
            </>
          ) : (
            <div className="absolute inset-0 -z-10 bg-linear-to-br from-brand-700 via-brand-900 to-black/35" />
          )}
          <div className="flex items-start justify-between gap-3">
            {menu.logoUrl ? (
              <img
                className="size-14 rounded-full bg-white object-cover shadow-md ring-2 ring-white sm:size-18"
                src={menu.logoUrl}
                alt=""
              />
            ) : (
              <span
                aria-hidden
                className="grid size-12 place-items-center rounded-full border border-white/60 bg-black/15 font-serif text-2xl sm:size-16 sm:text-3xl"
              >
                {menu.name.slice(0, 1)}
              </span>
            )}
            <button
              type="button"
              onClick={() => setLanguage(locale === "es" ? "en" : "es")}
              className="inline-flex min-h-9 items-center gap-2 rounded-full bg-black/60 px-3.5 text-sm font-medium backdrop-blur-sm hover:bg-black/80"
            >
              <Globe className="size-4" aria-hidden />
              {locale === "es" ? "English" : "Español"}
            </button>
          </div>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 break-words">
              <h1 className="font-serif text-[2.65rem] leading-[1.02] font-medium tracking-tight text-balance sm:text-6xl">
                {menu.name}
              </h1>
              {menu.description && (
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-pretty sm:text-base">
                  {menu.description}
                </p>
              )}
              {menu.address && (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-white/95">
                  <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span className="min-w-0">{menu.address}</span>
                </p>
              )}
            </div>
            {menu.locations.length > 0 && (
              <Button
                className="h-11 self-start rounded-full px-5 font-semibold ring-1 ring-white/30 hover:bg-brand-600 hover:brightness-110 sm:self-end"
                onClick={() => setBooking(true)}
              >
                <CalendarDays className="size-4" aria-hidden />
                {menu.locations.some((l) => l.units.length)
                  ? t("restaurant.reserveUnit")
                  : t("restaurant.reserve")}
              </Button>
            )}
          </div>
        </header>
        <MenuList key={slug} menu={menu} locale={locale} />
        {booking && (
          <Reservation
            key={slug}
            menu={menu}
            slug={slug}
            base={base}
            locale={locale}
            close={() => setBooking(false)}
          />
        )}
      </main>
    </div>
  );
}

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function MenuList({ menu, locale }: { menu: Menu; locale: string }) {
  const { i18n } = useTranslation();
  const t = i18n.getFixedT(locale);
  const [search, setSearch] = useState<string | null>(null);
  const [selected, setSelected] = useState<Dish | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const searching = search !== null;
  useEffect(() => {
    if (searching) input.current?.focus({ preventScroll: true });
  }, [searching]);
  const sectionNames = [...new Set(menu.items.map((item) => item.section))];
  const [category, setCategory] = useState<string | null>(null);
  const sections = new Map<string, { dish: Dish; position: number }[]>();
  const query = searchable(search ?? "");
  for (const [position, dish] of menu.items.entries()) {
    if (category && dish.section !== category) continue;
    if (query && !searchable([dish.name, dish.description, dish.section].join(" ")).includes(query))
      continue;
    const group = sections.get(dish.section) ?? [];
    group.push({ dish, position });
    sections.set(dish.section, group);
  }
  const price = (dish: Dish) =>
    dish.priceAmount === null ? t("restaurant.ask") : formatPrice(dish.priceAmount, menu.currency);
  const accent = darkEnough(menu.brandColor ?? DEFAULT_BRAND);
  const resetPosition = () => {
    if ((toolbar.current?.getBoundingClientRect().top ?? 0) <= 0)
      toolbar.current?.scrollIntoView({ block: "start" });
  };
  if (!menu.items.length)
    return <p className="p-8 text-center text-zinc-600">{t("restaurant.empty")}</p>;
  return (
    <>
      <div
        ref={toolbar}
        className="sticky top-0 z-10 flex min-h-16 items-center gap-3 border-b border-zinc-200 bg-white/95 px-5 py-2 backdrop-blur-md sm:px-10"
      >
        {search !== null ? (
          <div className="relative grow">
            <Search className="absolute top-3 left-3 size-4 text-zinc-500" aria-hidden />
            <Input
              type="search"
              ref={input}
              aria-label={t("restaurant.search")}
              placeholder={t("restaurant.search")}
              className="h-10 rounded-full pl-10 text-base"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                resetPosition();
              }}
            />
          </div>
        ) : sectionNames.length > 1 ? (
          <nav
            aria-label={t("restaurant.sections")}
            className="flex min-w-0 grow gap-1 overflow-x-auto p-1 [scrollbar-width:none]"
          >
            {[null, ...sectionNames].map((name) => (
              <button
                type="button"
                key={name ?? ""}
                aria-pressed={category === name}
                className={cn(
                  "min-h-10 shrink-0 rounded-full px-4 text-sm font-medium transition-colors",
                  category === name
                    ? "bg-brand-600 text-on-brand"
                    : "text-zinc-700 hover:bg-brand-50",
                )}
                onClick={(e) => {
                  setCategory(name);
                  e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  resetPosition();
                }}
              >
                {name ?? t("restaurant.all")}
              </button>
            ))}
          </nav>
        ) : (
          <span className="grow text-sm font-semibold">{t("restaurant.menu")}</span>
        )}
        <button
          type="button"
          aria-label={search === null ? t("restaurant.search") : t("restaurant.clearSearch")}
          className="grid size-10 shrink-0 place-items-center rounded-full border border-zinc-200 text-zinc-800 hover:bg-zinc-50"
          onClick={() => {
            setCategory(null);
            setSearch(search === null ? "" : null);
            resetPosition();
          }}
        >
          {search === null ? (
            <Search className="size-5" aria-hidden />
          ) : (
            <X className="size-5" aria-hidden />
          )}
        </button>
      </div>
      <div className="space-y-8 px-5 pt-6 pb-14 sm:space-y-10 sm:px-10 sm:pt-8">
        {!sections.size && (
          <p role="status" className="text-center text-zinc-600">
            {t("restaurant.noResults")}
          </p>
        )}
        {[...sections].map(([name, dishes]) => (
          <section key={name} id={`section-${sectionNames.indexOf(name)}`} className="scroll-mt-20">
            <h2 className="flex items-center gap-4 font-serif text-[1.75rem] leading-tight font-medium tracking-tight after:h-px after:grow after:bg-brand-200 sm:text-[2rem]">
              <span className="min-w-0 break-words">{name}</span>
            </h2>
            <div className="grid gap-x-10 gap-y-6 pt-4 sm:pt-5 md:grid-cols-2">
              {dishes.map(({ dish, position }) => (
                <article
                  key={position}
                  className="group relative flex min-w-0 items-start justify-between gap-4"
                >
                  <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5 break-words">
                    <h3 className="max-w-full text-[1.05rem] leading-snug font-semibold tracking-tight sm:text-lg">
                      <button
                        type="button"
                        className="max-w-full text-left break-words after:absolute after:inset-0 after:z-1 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand-600 focus-visible:after:ring-offset-4"
                        onClick={() => setSelected(dish)}
                      >
                        {dish.name}
                      </button>
                    </h3>
                    {dish.description && (
                      <p className="line-clamp-3 max-w-full text-sm leading-relaxed whitespace-pre-line text-zinc-600">
                        {dish.description}
                      </p>
                    )}
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      <span className="font-semibold tabular-nums" style={{ color: accent }}>
                        {price(dish)}
                      </span>
                      {!dish.available && <Badge>{t("restaurant.soldOut")}</Badge>}
                    </div>
                  </div>
                  {dish.photo && (
                    <DishPhoto key={dish.photo} src={dish.photo} muted={!dish.available} />
                  )}
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
      {selected && (
        <Modal open title={selected.name} onClose={() => setSelected(null)}>
          <div className="space-y-4 break-words">
            {selected.photo && <DishPhoto src={selected.photo} large />}
            {selected.description && (
              <p className="leading-relaxed whitespace-pre-line text-zinc-700">
                {selected.description}
              </p>
            )}
            <div className="flex items-center justify-between gap-3">
              <strong className="text-lg tabular-nums" style={{ color: accent }}>
                {price(selected)}
              </strong>
              {!selected.available && <Badge>{t("restaurant.soldOut")}</Badge>}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

function DishPhoto({
  src,
  large = false,
  muted = false,
}: {
  src: string;
  large?: boolean;
  muted?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <div
      className={cn(
        "shrink-0 overflow-hidden rounded-2xl bg-zinc-100",
        large ? "w-full" : "size-[28vw] max-h-36 max-w-36 sm:size-32 lg:size-36",
      )}
    >
      <img
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        src={src}
        onError={() => setFailed(true)}
        className={cn(
          "w-full",
          large
            ? "max-h-[48dvh] object-contain"
            : "h-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105",
          muted && "opacity-70 grayscale-50",
        )}
      />
    </div>
  );
}
function Reservation({
  menu,
  slug,
  base,
  locale,
  close,
}: {
  menu: Menu;
  slug: string;
  base: string;
  locale: string;
  close: () => void;
}) {
  const { i18n } = useTranslation();
  const t = i18n.getFixedT(locale);
  const today = todayIn(menu.timezone);
  const [date, setDate] = useState(today);
  const [party, setParty] = useState(menu.locations[0]?.tables ? "2" : "1");
  const [locationId, setLocation] = useState(menu.locations[0]?.id ?? "");
  const [time, setTime] = useState("");
  const place = menu.locations.find((l) => l.id === locationId);
  const [chosenUnit, setUnit] = useState("");
  const unitId = chosenUnit || (!place?.tables ? place?.units[0]?.id : undefined);
  const unit = place?.units.find((u) => u.id === unitId);
  const takeProof = useBookingProof(slug, !!time);
  const params = new URLSearchParams({ date, party, locationId });
  if (unitId) params.set("unitId", unitId);
  const slots = useQuery({
    queryKey: [base, "slots", date, party, locationId, unitId],
    queryFn: () => api<{ times: string[] }>(`${base}/slots?${params}`),
    enabled: !!date && Number(party) > 0 && Number(party) <= 500,
    retry: false,
  });
  const book = useMutation({
    mutationFn: async (form: FormData) =>
      api(`${base}/bookings`, {
        method: "POST",
        body: {
          locationId,
          date,
          time,
          party: Number(party),
          unitId,
          name: form.get("name"),
          phone: form.get("phone"),
          proof: await takeProof(),
        },
      }),
    onError: (error) => {
      if (error instanceof ApiError && error.code === "slot_taken") {
        setTime("");
        void slots.refetch();
      }
    },
  });
  const problem = book.error instanceof ApiError ? book.error : null;
  const message = problem?.fields.phone
    ? t("errors.invalid_phone")
    : problem?.code === "slot_taken"
      ? t("restaurant.conflict")
      : problem?.code === "already_booked"
        ? t("restaurant.duplicate")
        : problem?.code.startsWith("challenge")
          ? t("restaurant.verify")
          : errorMessage(t, book.error);
  return (
    <Modal
      open
      title={
        book.isSuccess
          ? t("restaurant.done")
          : place?.units.length
            ? t("restaurant.reserveUnit")
            : t("restaurant.reserve")
      }
      onClose={() => {
        if (!book.isPending) close();
      }}
    >
      {book.isSuccess ? (
        <div className="flex flex-col items-center gap-4 py-3 text-center break-words">
          <span className="grid size-16 place-items-center rounded-full bg-brand-50">
            <CheckCircle2
              aria-hidden
              className="size-9"
              style={{ color: darkEnough(menu.brandColor ?? DEFAULT_BRAND) }}
            />
          </span>
          <p className="max-w-full text-lg">
            {unit && <strong>{unit.name} · </strong>}
            {[place?.name, place?.address].filter(Boolean).join(" · ")}
          </p>
          <p>
            {formatDay(date, locale)} · {time} · {t("restaurant.guests", { count: Number(party) })}
          </p>
          <Button className="mt-2 h-11 w-full rounded-full" onClick={close}>
            {t("common.close")}
          </Button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            book.mutate(new FormData(e.currentTarget));
          }}
        >
          <fieldset
            disabled={book.isPending}
            className="grid min-w-0 gap-4 text-sm [&_input]:mt-1.5 [&_label]:font-medium [&_select]:mt-1.5"
          >
            <label htmlFor="menu-location">
              {t("restaurant.location")}
              <Select
                id="menu-location"
                value={locationId}
                onChange={(e) => {
                  setLocation(e.target.value);
                  setUnit("");
                  setParty(menu.locations.find((l) => l.id === e.target.value)?.tables ? "2" : "1");
                  setTime("");
                }}
              >
                {menu.locations.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
              {place?.address}
            </label>
            {place && place.units.length > 0 && (
              <label htmlFor="menu-unit">
                {t("restaurant.table")}
                <Select
                  id="menu-unit"
                  value={unitId ?? ""}
                  onChange={(e) => {
                    setUnit(e.target.value);
                    setParty(e.target.value ? "1" : "2");
                    setTime("");
                  }}
                >
                  {place.tables && <option value="">{t("restaurant.kinds.table")}</option>}
                  {place.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {t(`restaurant.kinds.${u.kind}`)} · {u.name} ({u.capacity})
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <div className="grid grid-cols-[1fr_1.6fr] gap-3">
              <label htmlFor="menu-party">
                {t("restaurant.party")}
                <Input
                  id="menu-party"
                  required
                  type="number"
                  min={1}
                  max={500}
                  value={party}
                  onChange={(e) => {
                    setParty(e.target.value);
                    setTime("");
                  }}
                />
              </label>
              <label htmlFor="menu-date" className="min-w-0">
                {t("restaurant.date")}
                <Input
                  id="menu-date"
                  required
                  type="date"
                  min={today}
                  max={addDays(today, menu.maxAdvanceDays)}
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setTime("");
                  }}
                />
              </label>
            </div>
            <p className="text-zinc-600">
              {t("restaurant.when", { minutes: menu.durationMin, zone: menu.timezone })}
            </p>
            {slots.isFetching ? (
              <Spinner />
            ) : slots.isError ? (
              <Alert>{errorMessage(t, slots.error)}</Alert>
            ) : (
              slots.data &&
              (slots.data.times.length ? (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {slots.data.times.map((hour) => (
                    <Button
                      key={hour}
                      className="rounded-xl"
                      aria-pressed={time === hour}
                      variant={time === hour ? "primary" : "secondary"}
                      onClick={() => setTime(hour)}
                    >
                      {hour}
                    </Button>
                  ))}
                </div>
              ) : (
                <p>{t("restaurant.noSlots")}</p>
              ))
            )}
            <label htmlFor="menu-name">
              {t("restaurant.name")}
              <Input id="menu-name" autoComplete="name" name="name" maxLength={120} required />
            </label>
            <label htmlFor="menu-phone">
              {t("restaurant.phone")}
              <Input
                id="menu-phone"
                type="tel"
                autoComplete="tel"
                name="phone"
                maxLength={40}
                required
              />
            </label>
            {book.isError && <Alert>{message}</Alert>}
            <Button
              type="submit"
              className="h-11 rounded-full"
              disabled={!slots.data?.times.includes(time)}
              loading={book.isPending}
            >
              {t("restaurant.confirm")}
            </Button>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
