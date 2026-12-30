import {
  addDays,
  appointmentEvent,
  type BookingDetails,
  bookingDetailsSchema,
  bookingTip,
  formatPhone,
  formatPrice,
  GENDERS,
  googleCalendarUrl,
  instantToZoned,
  outlookCalendarUrl,
  type PaymentProvider,
  parseTime,
  paymentDueNow,
  professionalCatalog,
  providerTakes,
  todayIn,
  zonedTimeToInstant,
} from "@openturnly/core";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import {
  ArrowRight,
  CalendarCheck,
  CalendarPlus,
  Check,
  ChevronLeft,
  Clock,
  CreditCard,
  Download,
  Globe,
  LoaderCircle,
  MapPin,
  RotateCcw,
  Search,
  Users,
  Video,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router";
import { Avatar } from "../components/avatar.tsx";
import { BirthDateField } from "../components/birth-date-field.tsx";
import { BookingBackdrop, isDarkTheme } from "../components/booking-backdrop.tsx";
import { BookingHeader } from "../components/booking-header.tsx";
import { Combobox } from "../components/combobox.tsx";
import { MonthCalendar } from "../components/month-calendar.tsx";
import { PhoneInput } from "../components/phone-input.tsx";
import { QuestionField } from "../components/question-field.tsx";
import { EMPTY_FORM_VALUE, type FormValue, ServiceForm } from "../components/service-form.tsx";
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  CopyField,
  Field,
  Input,
  Select,
  Spinner,
} from "../components/ui.tsx";
import {
  ApiError,
  type BookedAppointment,
  type PublicBusiness,
  type PublicCatalog,
} from "../lib/api.ts";
import {
  useAvailability,
  useBook,
  useCancelPayment,
  useGiftCodeCheck,
  usePaymentState,
  usePublicCatalog,
} from "../lib/booking.ts";
import { brandStyle } from "../lib/brand.ts";
import { cn } from "../lib/cn.ts";
import { formatDay, formatDuration } from "../lib/format.ts";
import { type FieldErrors, fieldMessage, validate } from "../lib/forms.ts";
import { browserTimeZone, useTimeZoneOptions, zoneCity } from "../lib/locale.ts";
import { useBookingProof } from "../lib/proof.ts";
import { useTabBrand } from "../lib/tab-brand.ts";

type Step = "location" | "service" | "datetime" | "details" | "form" | "confirm";
type T = TFunction;

/**
 * Inside another website (/<slug>?embed, see public/embed.js): the page has no background
 * of its own and tells the website how tall it is, so it fits without an inner scrollbar.
 */
function useEmbedded(embedded: boolean) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = frame.current;
    if (!embedded || !element || window.parent === window) return;
    document.documentElement.classList.add("embedded");
    const report = () =>
      window.parent.postMessage(
        { type: "openturnly:height", height: element.getBoundingClientRect().height },
        "*",
      );
    const observer = new ResizeObserver(report);
    observer.observe(element);
    // Escape pressed in here never reaches the website: it closes the popup through this.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") window.parent.postMessage({ type: "openturnly:close" }, "*");
    };
    document.addEventListener("keydown", onKey);
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", onKey);
    };
  }, [embedded]);
  return frame;
}

/** The page a business shares with its customers: /<slug>. */
export function PublicBookingPage() {
  const { slug = "", link } = useParams();
  const [searchParams] = useSearchParams();
  const embedded = searchParams.has("embed");
  const catalog = usePublicCatalog(slug, link);
  const { i18n } = useTranslation();
  // Shown in the business's language, without changing the visitor's saved preference.
  const locale = catalog.data?.business.locale ?? i18n.resolvedLanguage ?? "es";
  const t = i18n.getFixedT(locale);
  const frame = useEmbedded(embedded && catalog.isSuccess);
  // Past the first step the header shrinks on phones, to leave the screen to the booking.
  const [underway, setUnderway] = useState(false);

  const shown = catalog.data;
  useTabBrand(
    shown?.link ? `${shown.link.name} · ${shown.business.name}` : shown?.business.name,
    shown?.business.logoUrl,
  );

  if (catalog.isPending) return <Spinner className={embedded ? "py-24" : "min-h-screen"} />;
  if (catalog.isError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 text-center">
        <h1 className="text-xl font-semibold">{t("publicPage.notFoundTitle")}</h1>
        <p className="mt-2 text-sm text-zinc-500">{t("publicPage.notFoundBody")}</p>
      </div>
    );
  }
  const { business } = catalog.data;
  if (embedded) {
    // The website around it already shows who the business is: just the booking steps.
    return (
      <div ref={frame} className="p-px" style={brandStyle(business.brandColor)}>
        <main
          className={cn(
            "mx-auto max-w-3xl overflow-clip bg-white",
            // A popup is already a white panel; on the page it's a card.
            searchParams.get("embed") !== "popup" && "rounded-2xl ring-1 ring-zinc-950/10",
          )}
        >
          <LinkIntro catalog={catalog.data} />
          <BookingWizard slug={slug} catalog={catalog.data} t={t} locale={locale} />
        </main>
      </div>
    );
  }
  return (
    <div
      className="relative isolate min-h-dvh sm:px-6 sm:py-14"
      style={brandStyle(business.brandColor)}
    >
      <BookingBackdrop fixed theme={business.pageTheme} coverUrl={business.coverUrl} />
      <main
        className={cn(
          // On phones it's the whole screen; from there up, a card on the business's background.
          "mx-auto flex min-h-dvh max-w-3xl flex-col overflow-clip bg-white sm:block sm:min-h-0 sm:rounded-3xl sm:shadow-[0_32px_80px_-24px_rgb(15_15_35/0.35)] sm:ring-1",
          isDarkTheme(business.pageTheme) ? "sm:ring-white/10" : "sm:ring-zinc-950/5",
        )}
      >
        {underway && <BookingBar business={business} />}
        <div className={underway ? "max-sm:hidden" : undefined}>
          <BookingHeader business={business} />
          {catalog.data.menuPublished && !underway && (
            <a
              href={`/${business.slug}/menu/view`}
              className="block border-b border-zinc-100 px-5 py-3 text-center text-sm font-medium text-brand-700 underline underline-offset-4"
            >
              {t("restaurant.qr")}
            </a>
          )}
          <LinkIntro catalog={catalog.data} />
        </div>
        <BookingWizard
          slug={slug}
          catalog={catalog.data}
          t={t}
          locale={locale}
          onUnderway={setUnderway}
        />
      </main>
    </div>
  );
}

/** Phones, once a service is chosen: who the booking is with, in one line. */
function BookingBar({ business }: { business: PublicCatalog["business"] }) {
  return (
    <div className="flex items-center gap-2.5 border-b border-zinc-100 px-5 py-2.5 sm:hidden">
      {business.logoUrl ? (
        <img src={business.logoUrl} alt="" className="size-8 rounded-lg object-cover" />
      ) : (
        <span
          className="grid size-8 place-items-center rounded-lg bg-brand-50 text-sm font-semibold text-brand-700"
          aria-hidden
        >
          {business.name.charAt(0).toUpperCase()}
        </span>
      )}
      <span className="truncate text-[15px] font-semibold text-zinc-900">{business.name}</span>
    </div>
  );
}

/** Opened through one of the business's booking links: its name and what it's for. */
function LinkIntro({ catalog }: { catalog: PublicCatalog }) {
  const { link } = catalog;
  if (!link) return null;
  return (
    <div className="border-b border-zinc-100 px-5 py-4 sm:px-8">
      <h2 className="text-base font-semibold text-zinc-900">{link.name}</h2>
      {link.description && (
        <p className="mt-1 text-sm whitespace-pre-line text-zinc-600">{link.description}</p>
      )}
    </div>
  );
}

/** What the customer is typing; checked and cleaned with `bookingDetailsSchema`. */
type DraftCustomer = {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  birthDate: string;
  document: string;
  gender: string;
};

const EMPTY_CUSTOMER: DraftCustomer = {
  email: "",
  phone: "",
  firstName: "",
  lastName: "",
  birthDate: "",
  document: "",
  gender: "",
};

/** "14 de mayo de 1990". */
function formatBirthDate(date: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.parse(`${date}T00:00:00Z`));
}

/**
 * The customer's details are remembered on their own device after a booking, so the next
 * one is quicker. Nothing is looked up on the server: typing someone's phone number must
 * never reveal their name.
 */
function savedCustomerKey(slug: string) {
  return `openturnly:customer:${slug}`;
}

function readSavedCustomer(slug: string): DraftCustomer | null {
  try {
    const saved = JSON.parse(localStorage.getItem(savedCustomerKey(slug)) ?? "null");
    if (typeof saved?.firstName !== "string" || typeof saved?.lastName !== "string") return null;
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      firstName: saved.firstName,
      lastName: saved.lastName,
      phone: text(saved.phone),
      email: text(saved.email),
      birthDate: text(saved.birthDate),
      document: text(saved.document),
      gender: text(saved.gender),
    };
  } catch {
    return null;
  }
}

function writeSavedCustomer(slug: string, customer: BookingDetails["customer"] | null) {
  try {
    if (customer) localStorage.setItem(savedCustomerKey(slug), JSON.stringify(customer));
    else localStorage.removeItem(savedCustomerKey(slug));
  } catch {
    // Private mode or blocked storage: the form just starts empty next time.
  }
}

function withoutProfessional(params: URLSearchParams) {
  const next = new URLSearchParams(params);
  next.delete("professional");
  return `?${next}`;
}

function BookingWizard({
  slug,
  catalog,
  t,
  locale,
  onUnderway,
}: {
  slug: string;
  catalog: PublicCatalog;
  t: T;
  locale: string;
  /** Told whether the customer is past the first step. */
  onUnderway?: (underway: boolean) => void;
}) {
  const { business, professionals } = catalog;
  const [searchParams, setSearchParams] = useSearchParams();
  const direct = professionalCatalog(catalog, searchParams.get("professional"));
  const locations = direct?.locations ?? catalog.locations;
  const offered = direct?.services ?? catalog.services;
  // With several locations the customer starts by choosing where. A link to one location
  // (?local=<id>) starts on its services. The time comes before the person: customers see
  // who is free when, instead of picking someone first and finding them fully booked.
  const severalLocations = locations.length > 1;
  const steps: Step[] = [
    ...(severalLocations ? (["location"] as const) : []),
    "service",
    "datetime",
    "details",
    "confirm",
  ];
  const linked = locations.find((place) => place.id === searchParams.get("local"));

  const [stepIndex, setStepIndex] = useState(severalLocations && linked ? 1 : 0);
  const [locationId, setLocationId] = useState<string | null>(
    linked?.id ?? (severalLocations ? null : (locations[0]?.id ?? null)),
  );
  const location = locations.find((place) => place.id === locationId);
  // What the chosen location offers.
  const services = location
    ? offered.filter((service) => location.serviceIds.includes(service.id))
    : offered;
  const [serviceId, setServiceId] = useState<string | null>(null);
  // A service with its own form gets one more step, before confirming.
  const serviceForm = serviceId ? catalog.serviceForms?.[serviceId] : undefined;
  if (serviceForm) steps.splice(steps.indexOf("confirm"), 0, "form");
  const [formValue, setFormValue] = useState<FormValue>(EMPTY_FORM_VALUE);
  // Someone the customer wants to see (narrows the times), or null for anyone.
  const [preferredId, setPreferredId] = useState<string | null>(null);
  // Who they picked among those free at the chosen time, or null for "no preference".
  const [staffId, setStaffId] = useState<string | null>(null);
  // The chosen time, as the business writes it: what gets booked.
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  // The day open in the calendar, as the customer sees it: far away it can be another date.
  const [day, setDay] = useState<string | null>(null);
  const [customerZone, setCustomerZone] = useState(browserTimeZone);
  const [customer, setCustomer] = useState<DraftCustomer>(
    () => readSavedCustomer(slug) ?? EMPTY_CUSTOMER,
  );
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // The checked and cleaned details, ready to book.
  const [details, setDetails] = useState<BookingDetails | null>(null);
  const [remembered, setRemembered] = useState(() => readSavedCustomer(slug) !== null);
  const [website, setWebsite] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [booked, setBooked] = useState<BookedAppointment | null>(null);
  // A discount code that worked for the chosen service.
  const [gift, setGift] = useState<{ code: string; discountAmount: number } | null>(null);
  // Where paying online is optional: whether they chose to pay now.
  const [payNow, setPayNow] = useState(true);
  const [tipPercent, setTipPercent] = useState<0 | 5 | 10>(0);
  // Who they chose to pay with; null until they do, which means the first one offered.
  const [provider, setProvider] = useState<PaymentProvider | null>(null);
  // The page is on its way to the payment form: the button keeps spinning until it's gone.
  const [leaving, setLeaving] = useState(false);
  // Inside another website the payment form opens in a new tab; this page waits for it.
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const paymentId = waitingFor ?? searchParams.get("payment");
  // The anti-bot puzzle is solved in the background from the moment a time is being chosen.
  const takeProof = useBookingProof(slug, stepIndex >= steps.indexOf("datetime"));
  const book = useBook(slug, takeProof);
  const queryClient = useQueryClient();
  // Usually instant; while a business is flooded with bookings the puzzle takes longer.
  const [slowCheck, setSlowCheck] = useState(false);
  useEffect(() => {
    if (!book.isPending) {
      setSlowCheck(false);
      return;
    }
    const timer = setTimeout(() => setSlowCheck(true), 2_000);
    return () => clearTimeout(timer);
  }, [book.isPending]);

  const underway = stepIndex > 0 || booked !== null || Boolean(paymentId);
  useEffect(() => onUnderway?.(underway), [onUnderway, underway]);

  const step = steps[stepIndex] ?? "service";
  const resourceId = preferredId ?? staffId;
  const professional = professionals.find((member) => member.id === resourceId);
  const service = services.find((item) => item.id === serviceId);
  // Online, times are the customer's. In person they're the ones at the business's door.
  const zone = service?.mode === "online" ? customerZone : business.timezone;
  const clearTime = () => {
    setDay(null);
    setDate(null);
    setTime(null);
  };
  /** Picks a service; a different one starts the date, time and person over. */
  const chooseService = (id: string) => {
    if (id !== serviceId) {
      setGift(null);
      setTipPercent(0);
      clearTime();
      setPreferredId(direct?.person.id ?? null);
      setStaffId(null);
      setFormValue(EMPTY_FORM_VALUE);
    }
    setServiceId(id);
  };
  /** Picks a location; another one starts the service, date, time and person over. */
  const chooseLocation = (id: string) => {
    if (id !== locationId) {
      setServiceId(null);
      clearTime();
      setPreferredId(null);
      setStaffId(null);
    }
    setLocationId(id);
  };
  // Who can do the chosen service, at the chosen location.
  const team = professionals.filter(
    (member) =>
      serviceId &&
      member.serviceIds.includes(serviceId) &&
      (!location || location.professionalIds.includes(member.id)),
  );

  // When the step last changed. "Continuar" sits in the same place on every step, so a quick
  // second click would land on the next step's button: submitting an empty form, or booking
  // without a look at the summary.
  const arrivedAt = useRef(0);
  const settled = () => Date.now() - arrivedAt.current > 500;

  const goTo = (index: number) => {
    setNotice(null);
    // Errors only show after trying to continue, not when coming back to the form.
    setErrors({});
    arrivedAt.current = Date.now();
    setStepIndex(Math.max(0, Math.min(index, steps.length - 1)));
    window.scrollTo({ top: 0, behavior: "smooth" });
    // Inside another website, that website scrolls back to the top of the booking page.
    if (searchParams.has("embed") && window.parent !== window) {
      window.parent.postMessage({ type: "openturnly:step" }, "*");
    }
  };
  const next = () => goTo(stepIndex + 1);
  const back = () => goTo(stepIndex - 1);

  // A free service shows no price at all, instead of a zero.
  const price = (amount: number | null) =>
    amount === 0
      ? null
      : amount === null
        ? t("services.priceOnRequest")
        : formatPrice(amount, business.currency);
  const toPay = (service?.priceAmount ?? 0) - (gift?.discountAmount ?? 0);
  // Who can charge what this service asks for: not everyone takes every amount.
  const askable = service ? paymentDueNow(service, toPay, true) : 0;
  const methodsFor = (amount: number) =>
    catalog.paymentMethods.filter((method) =>
      providerTakes(method.provider, amount, business.currency),
    );
  const optional = service?.paymentMode === "optional";
  const canPayOnline = methodsFor(askable).length > 0;
  const paysNow = payNow && canPayOnline;
  const dueForService = service ? paymentDueNow(service, toPay, paysNow) : 0;
  const offerTip =
    business.onlineTipsEnabled && team.length > 0 && canPayOnline && dueForService >= 20;
  const tip = offerTip ? bookingTip(dueForService, tipPercent) : 0;
  const dueNow = dueForService + tip;
  const payMethods = methodsFor(dueNow);
  const payMethod = payMethods.find((method) => method.provider === provider) ?? payMethods[0];
  const cannotPay = dueNow > 0 && !payMethod;

  const startOver = () => {
    setBooked(null);
    setTipPercent(0);
    setProvider(null);
    setPayNow(true);
    setWaitingFor(null);
    const kept = new URLSearchParams();
    for (const name of ["embed", "local", "professional"]) {
      const value = searchParams.get(name);
      if (value !== null) kept.set(name, value);
    }
    setSearchParams(kept, { replace: true });
    if (severalLocations) setLocationId(null);
    setServiceId(null);
    clearTime();
    setStepIndex(0);
  };

  const confirm = () => {
    if (!service || !date || !time || !details) return;
    book.mutate(
      {
        ...(catalog.link ? { link: catalog.link.slug } : {}),
        ...(location ? { locationId: location.id } : {}),
        serviceId: service.id,
        resourceId,
        date,
        time,
        ...(service.mode === "online" ? { customerTimeZone: customerZone } : {}),
        customer: details.customer,
        answers: Object.fromEntries(details.answers.map((answer) => [answer.id, answer.value])),
        ...(gift ? { giftCode: gift.code } : {}),
        ...(optional ? { payNow: paysNow } : {}),
        ...(tip ? { tipPercent } : {}),
        ...(dueNow > 0 && payMethods.length > 1 && payMethod
          ? { paymentProvider: payMethod.provider }
          : {}),
        ...(serviceForm ? { serviceForm: { version: serviceForm.version, ...formValue } } : {}),
        website,
      },
      {
        onSuccess: ({ appointment, payment }) => {
          writeSavedCustomer(slug, details.customer);
          if (!payment) {
            setBooked(appointment);
          } else if (!payment.checkoutUrl) {
            // Paid from this page. In the address, so reloading doesn't lose the QR.
            const waiting = new URLSearchParams(searchParams);
            waiting.set("payment", payment.id);
            setSearchParams(waiting, { replace: true });
            window.scrollTo({ top: 0 });
          } else if (searchParams.has("embed") && window.parent !== window) {
            window.open(payment.checkoutUrl, "_blank");
            setWaitingFor(payment.id);
          } else {
            setLeaving(true);
            window.location.assign(payment.checkoutUrl);
          }
        },
        onError: (error) => {
          const code = error instanceof ApiError ? error.code : "unknown_error";
          // The code stopped working meanwhile (its last use went to someone else).
          if (code === "gift_card_unusable" || code === "gift_card_not_found") setGift(null);
          if (code === "slot_taken") {
            // Someone got there first: back to the times, which reload without that one.
            setTime(null);
            setStaffId(null);
            goTo(steps.indexOf("datetime"));
          }
          // The business changed its form meanwhile: fill in the new one.
          if (code === "form_changed" || code === "service_form_required") {
            setFormValue(EMPTY_FORM_VALUE);
            void queryClient.invalidateQueries({ queryKey: ["public", slug] });
            goTo(steps.indexOf("details"));
          }
          if (code === "already_booked" && error instanceof ApiError) {
            // The same person already has an appointment at that time: say which one.
            const when = instantToZoned(Date.parse(error.fields.startsAt ?? ""), zone);
            setNotice(
              t("booking.errors.already_booked", {
                date: `${formatDay(when.date, locale)} · ${when.time}`,
                code: error.fields.code,
              }),
            );
            return;
          }
          setNotice(
            t([
              `booking.errors.${code}`,
              "errors.unknown_error",
            ] as unknown as "errors.unknown_error"),
          );
        },
      },
    );
  };

  /** Fixing a field clears its error right away instead of at the next try. */
  const clearErrors = (paths: string[]) =>
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([path]) => !paths.includes(path))),
    );
  const editCustomer = (value: DraftCustomer) => {
    const changed = (Object.keys(value) as (keyof DraftCustomer)[]).filter(
      (field) => value[field] !== customer[field],
    );
    clearErrors(changed.map((field) => `customer.${field}`));
    setCustomer(value);
  };
  const editAnswers = (value: Record<string, string>) => {
    clearErrors(
      Object.keys(value).flatMap((id) => (value[id] !== answers[id] ? [`answers.${id}`] : [])),
    );
    setAnswers(value);
  };

  const submitDetails = (event: FormEvent) => {
    event.preventDefault();
    const result = validate(bookingDetailsSchema(business.bookingForm, business.country), {
      customer,
      answers,
    });
    setErrors(result.errors ?? {});
    if (result.data) {
      setDetails(result.data);
      next();
    }
  };

  if (paymentId) {
    return (
      <div className="border-zinc-100 sm:mt-6 sm:border-t">
        <PaymentResult
          slug={slug}
          business={{ slug, name: business.name, phone: business.phone }}
          paymentId={paymentId}
          showLocation={severalLocations}
          timeZone={business.timezone}
          t={t}
          locale={locale}
          onAgain={startOver}
        />
      </div>
    );
  }

  if (booked) {
    return (
      <div className="border-zinc-100 sm:mt-6 sm:border-t">
        <BookingDone
          appointment={booked}
          business={{ slug, name: business.name, phone: business.phone }}
          timeZone={business.timezone}
          showLocation={severalLocations}
          t={t}
          locale={locale}
          onAgain={startOver}
        />
      </div>
    );
  }

  const labels: Record<Step, string> = {
    location: t("booking.steps.location"),
    service: t("booking.steps.service"),
    datetime: t("booking.steps.datetime"),
    details: t("booking.steps.details"),
    form: t("serviceForms.public.step"),
    confirm: t("booking.steps.confirm"),
  };
  const titles: Record<Step, string> = {
    location: t("booking.titles.location"),
    service: t("booking.titles.service"),
    datetime: t("booking.titles.datetime"),
    details: t("booking.titles.details"),
    form: t("serviceForms.public.title"),
    confirm: t("booking.titles.confirm"),
  };

  return (
    <section
      className={cn("booking-steps flex flex-1 flex-col sm:mt-6 sm:block", !underway && "mt-5")}
    >
      {/* Phones: how far along, across the whole width. The names don't fit. */}
      <div className="px-5 pt-4 sm:hidden">
        <div className="flex gap-1.5" aria-hidden>
          {steps.map((item, index) => (
            <span
              key={item}
              className={cn(
                "h-1 flex-1 rounded-full transition-colors",
                index <= stepIndex ? "bg-brand-600" : "bg-zinc-200",
              )}
            />
          ))}
        </div>
        <p className="mt-3 text-[13px] font-medium text-zinc-500">
          {t("booking.stepOf", { current: stepIndex + 1, total: steps.length })}
        </p>
      </div>
      <ol className="hidden items-center gap-2 overflow-x-auto border-y border-zinc-100 bg-zinc-50/70 px-8 py-3.5 [scrollbar-width:none] sm:flex">
        {steps.map((item, index) => {
          const state = index < stepIndex ? "done" : index === stepIndex ? "current" : "todo";
          return (
            <li key={item} className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {index > 0 && (
                <span
                  className={cn(
                    "h-px w-3 sm:w-6",
                    index <= stepIndex ? "bg-brand-300" : "bg-zinc-200",
                  )}
                />
              )}
              <button
                type="button"
                disabled={state === "todo"}
                onClick={() => goTo(index)}
                className="flex items-center gap-2 disabled:cursor-default"
              >
                <span
                  className={cn(
                    "grid size-6 place-items-center rounded-full text-xs font-semibold transition-colors",
                    state === "done" && "bg-brand-100 text-brand-700",
                    state === "current" && "bg-brand-600 text-on-brand",
                    state === "todo" && "bg-zinc-100 text-zinc-400",
                  )}
                >
                  {state === "done" ? <Check className="size-3.5" aria-hidden /> : index + 1}
                </span>
                <span
                  className={cn(
                    "text-[13px] font-medium",
                    state === "current" ? "text-zinc-900" : "hidden text-zinc-500 sm:inline",
                  )}
                >
                  {labels[item]}
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="flex-1 px-5 pt-1 pb-8 sm:px-8 sm:py-6">
        <h2 className="mb-5 text-xl font-semibold tracking-tight text-zinc-900 sm:text-lg sm:tracking-normal">
          {titles[step]}
        </h2>
        {notice && (
          <div className="mb-5">
            <Alert>{notice}</Alert>
          </div>
        )}

        {direct && (step === "location" || step === "service") && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-brand-50 px-4 py-3 text-sm">
            <span className="font-medium text-zinc-900">{direct.person.name}</span>
            <a
              className="text-brand-700 underline underline-offset-4"
              href={withoutProfessional(searchParams)}
            >
              {t("professionals.showEveryone")}
            </a>
          </div>
        )}
        {step === "location" && (
          <ul className="space-y-3">
            {locations.map((place) => (
              <li key={place.id}>
                <button
                  type="button"
                  onClick={() => {
                    chooseLocation(place.id);
                    next();
                  }}
                  className={cn(
                    "group block w-full rounded-2xl border p-4 text-left transition duration-200 hover:-translate-y-px hover:border-brand-300 hover:shadow-[0_12px_28px_-16px_rgb(15_15_35/0.35)] sm:p-5",
                    place.id === locationId
                      ? "border-brand-500 bg-brand-50/40"
                      : "border-zinc-200 bg-white",
                  )}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-900">{place.name}</div>
                      {place.address && (
                        <div className="mt-1.5 flex items-start gap-1.5 text-sm text-zinc-500">
                          <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                          <span>{place.address}</span>
                        </div>
                      )}
                      {place.phone && (
                        <div className="mt-1 text-sm text-zinc-500 tabular-nums">{place.phone}</div>
                      )}
                    </div>
                    <ArrowRight
                      className="mt-0.5 size-4 shrink-0 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600"
                      aria-hidden
                    />
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}

        {step === "service" &&
          (services.length === 0 ? (
            <p className="text-sm text-zinc-500">{t("booking.noServices")}</p>
          ) : (
            <ServiceMenu
              services={services}
              selectedId={serviceId}
              price={price}
              onChoose={(id) => {
                chooseService(id);
                next();
              }}
            />
          ))}

        {step === "datetime" && service && (
          <DateTimeStep
            slug={slug}
            catalog={catalog}
            locationId={location?.id ?? null}
            serviceId={service.id}
            team={team}
            preferredId={preferredId}
            onPreferred={(id) => {
              setPreferredId(id);
              setStaffId(null);
              setTime(null);
            }}
            staffId={staffId}
            onStaff={setStaffId}
            zone={zone}
            onZone={service.mode === "online" ? setCustomerZone : null}
            day={day}
            onDay={(value) => {
              clearTime();
              setDay(value);
              setStaffId(null);
            }}
            chosen={date && time ? { date, time } : null}
            onTime={(slot) => {
              setDay(slot.day);
              setDate(slot.date);
              setTime(slot.time);
              setStaffId(null);
            }}
            t={t}
            locale={locale}
          />
        )}

        {step === "details" && remembered && (
          <p className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-[13px] text-zinc-600">
            {t("booking.rememberedNote", { name: customer.firstName })}
            <button
              type="button"
              onClick={() => {
                writeSavedCustomer(slug, null);
                setCustomer(EMPTY_CUSTOMER);
                setRemembered(false);
              }}
              className="font-medium text-brand-700 hover:underline"
            >
              {t("booking.notMe")}
            </button>
          </p>
        )}

        {step === "details" && (
          <DetailsForm
            // Remounts the phone field when the saved details are cleared.
            key={remembered ? "saved" : "fresh"}
            business={business}
            customer={customer}
            onCustomer={editCustomer}
            answers={answers}
            onAnswers={editAnswers}
            errors={errors}
            website={website}
            onWebsite={setWebsite}
            onSubmit={submitDetails}
            t={t}
            locale={locale}
          />
        )}

        {step === "form" && serviceForm && (
          <ServiceForm
            definition={serviceForm.definition}
            value={formValue}
            onChange={setFormValue}
            onComplete={next}
            submitLabel={t("booking.next")}
            t={t}
          />
        )}

        {step === "confirm" && service && date && time && details && (
          <Summary
            rows={[
              ...(service.mode === "online"
                ? [{ label: t("booking.place"), value: t("booking.onlinePlace") }]
                : severalLocations && location
                  ? [
                      {
                        label: t("booking.location"),
                        value: [location.name, location.address].filter(Boolean).join(" · "),
                      },
                    ]
                  : []),
              {
                label: t("booking.date"),
                value: formatMoment(slotInstant({ date, time }, business.timezone), zone, locale),
              },
              ...(zone !== business.timezone
                ? [{ label: t("booking.timeZone"), value: zoneCity(zone, locale) }]
                : []),
              ...(professional || team.length > 1
                ? [
                    {
                      label: t("booking.professional"),
                      value: professional?.name ?? t("booking.anyone"),
                    },
                  ]
                : []),
              { label: t("booking.service"), value: service.name },
              {
                label: t("booking.customer"),
                value: `${details.customer.firstName} ${details.customer.lastName}`,
              },
              ...(details.customer.phone
                ? [{ label: t("booking.phone"), value: formatPhone(details.customer.phone) }]
                : []),
              ...(details.customer.email
                ? [{ label: t("booking.email"), value: details.customer.email }]
                : []),
              ...(details.customer.birthDate
                ? [
                    {
                      label: t("booking.birthDate"),
                      value: formatBirthDate(details.customer.birthDate, locale),
                    },
                  ]
                : []),
              ...(details.customer.document
                ? [{ label: t("booking.document"), value: details.customer.document }]
                : []),
              ...(details.customer.gender
                ? [
                    {
                      label: t("booking.gender"),
                      value: t(`booking.genders.${details.customer.gender}`),
                    },
                  ]
                : []),
              ...details.answers.map((answer) => ({ label: answer.label, value: answer.value })),
              ...(gift && service.priceAmount
                ? [
                    {
                      label: t("booking.price"),
                      money: true,
                      value: formatPrice(service.priceAmount, business.currency),
                    },
                    {
                      label: t("booking.discountCode", { code: gift.code }),
                      money: true,
                      value: `−${formatPrice(gift.discountAmount, business.currency)}`,
                    },
                  ]
                : []),
              ...(tip
                ? [
                    {
                      label: t("onlineTips.label"),
                      value: formatPrice(tip, business.currency),
                      money: true,
                    },
                  ]
                : []),
            ]}
            total={
              (gift || tip) && service.priceAmount
                ? formatPrice(toPay + tip, business.currency)
                : price(service.priceAmount)
            }
            paid={
              dueNow > 0
                ? {
                    label: t("booking.payNow"),
                    amount: formatPrice(dueNow, business.currency),
                    rest: toPay - dueForService,
                    currency: business.currency,
                  }
                : undefined
            }
            t={t}
          />
        )}
        {step === "confirm" && optional && toPay > 0 && canPayOnline && (
          <PayChoice
            payNow={payNow}
            onChange={(value) => {
              setPayNow(value);
              setTipPercent(0);
            }}
            amount={formatPrice(toPay, business.currency)}
            t={t}
          />
        )}
        {step === "confirm" && offerTip && (
          <fieldset className="mt-5 flex flex-wrap gap-2">
            <legend className="mb-2 text-sm font-medium text-zinc-900">
              {t("onlineTips.label")}
            </legend>
            {([0, 5, 10] as const).map((percent) => {
              const amount = bookingTip(dueForService, percent);
              if (methodsFor(dueForService + amount).length === 0) return null;
              return (
                <label
                  key={percent}
                  className={cn(
                    "flex flex-1 cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl border px-3 py-3 text-sm",
                    percent === tipPercent
                      ? "border-brand-500 ring-1 ring-brand-500"
                      : "border-zinc-200 hover:border-zinc-300",
                  )}
                >
                  <input
                    type="radio"
                    name="tip"
                    className="accent-brand-600"
                    checked={percent === tipPercent}
                    onChange={() => setTipPercent(percent)}
                  />
                  {percent
                    ? `${percent}% · ${formatPrice(amount, business.currency)}`
                    : t("onlineTips.none")}
                </label>
              );
            })}
          </fieldset>
        )}
        {step === "confirm" && dueNow > 0 && payMethods.length > 1 && payMethod && (
          <PayMethodChoice
            methods={payMethods}
            chosen={payMethod.provider}
            onChange={setProvider}
            t={t}
          />
        )}
        {step === "confirm" && cannotPay && (
          <div className="mt-4">
            <Alert>{t("booking.errors.payment_amount_unsupported")}</Alert>
          </div>
        )}
        {step === "confirm" && service && service.priceAmount !== 0 && (
          <GiftCodeBox
            slug={slug}
            serviceId={service.id}
            applied={gift}
            onApply={(value) => {
              setGift(value);
              setTipPercent(0);
            }}
            t={t}
          />
        )}
        {step === "confirm" && slowCheck && (
          <p className="mt-4 flex items-center gap-2 text-[13px] text-zinc-500" role="status">
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
            {t("booking.verifying")}
          </p>
        )}
      </div>

      {stepIndex > 0 && (
        <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t border-zinc-100 bg-white/95 px-5 py-3 backdrop-blur max-sm:[&>button]:h-12 max-sm:[&>button]:rounded-xl max-sm:[&>button]:text-base max-sm:[&>button:last-child]:flex-1 sm:px-8 sm:py-4">
          <Button variant="secondary" onClick={back}>
            <ChevronLeft className="size-4" aria-hidden />
            {t("common.back")}
          </Button>
          {/* Distinct keys: reusing one <button> whose type flips to "submit" mid-click
              would submit the details form the moment it appears. */}
          {step === "confirm" ? (
            <Button
              key="confirm"
              onClick={() => settled() && confirm()}
              disabled={cannotPay}
              loading={book.isPending || leaving}
            >
              {dueNow > 0 ? (
                <CreditCard className="size-4" aria-hidden />
              ) : (
                <CalendarCheck className="size-4" aria-hidden />
              )}
              {dueNow > 0
                ? t("booking.payAndBook", { amount: formatPrice(dueNow, business.currency) })
                : t("booking.confirm")}
            </Button>
          ) : step === "details" ? (
            <Button
              key="details"
              type="submit"
              form="details-form"
              onClick={(event) => {
                if (!settled()) event.preventDefault();
              }}
            >
              {t("booking.next")}
            </Button>
          ) : step === "datetime" ? (
            <Button key="datetime" onClick={() => settled() && next()} disabled={!date || !time}>
              {t("booking.next")}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** "Tus datos": name, then whichever contact details and questions the business asks for. */
function DetailsForm({
  business,
  customer,
  onCustomer,
  answers,
  onAnswers,
  errors,
  website,
  onWebsite,
  onSubmit,
  t,
  locale,
}: {
  business: PublicBusiness;
  customer: DraftCustomer;
  onCustomer: (customer: DraftCustomer) => void;
  answers: Record<string, string>;
  onAnswers: (answers: Record<string, string>) => void;
  errors: FieldErrors;
  website: string;
  onWebsite: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  t: T;
  locale: string;
}) {
  const form = business.bookingForm;
  const set = (field: keyof DraftCustomer, value: string) =>
    onCustomer({ ...customer, [field]: value });

  return (
    <form id="details-form" onSubmit={onSubmit} noValidate className="grid gap-5 sm:grid-cols-2">
      <Field
        label={t("booking.firstName")}
        error={fieldMessage(t, "name", errors["customer.firstName"])}
      >
        {(props) => (
          <Input
            {...props}
            autoComplete="given-name"
            autoCapitalize="words"
            value={customer.firstName}
            onChange={(event) => set("firstName", event.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("booking.lastName")}
        error={fieldMessage(t, "name", errors["customer.lastName"])}
      >
        {(props) => (
          <Input
            {...props}
            autoComplete="family-name"
            autoCapitalize="words"
            value={customer.lastName}
            onChange={(event) => set("lastName", event.target.value)}
          />
        )}
      </Field>
      {form.phone !== "hidden" && (
        <Field
          label={t("booking.phone")}
          optional={form.phone === "optional"}
          error={fieldMessage(t, "phone", errors["customer.phone"])}
        >
          {(props) => (
            <PhoneInput
              id={props.id}
              invalid={Boolean(errors["customer.phone"])}
              value={customer.phone}
              onChange={(phone) => set("phone", phone)}
              defaultCountry={business.country}
              locale={locale}
              searchPlaceholder={t("booking.searchCountry")}
            />
          )}
        </Field>
      )}
      {form.email !== "hidden" && (
        <Field
          label={t("booking.email")}
          optional={form.email === "optional"}
          error={fieldMessage(t, "email", errors["customer.email"])}
        >
          {(props) => (
            <Input
              {...props}
              type="email"
              autoComplete="email"
              value={customer.email}
              onChange={(event) => set("email", event.target.value)}
            />
          )}
        </Field>
      )}
      {(form.birthDate ?? "hidden") !== "hidden" && (
        <Field
          label={t("booking.birthDate")}
          optional={form.birthDate === "optional"}
          error={fieldMessage(t, "birthDate", errors["customer.birthDate"])}
        >
          {(props) => (
            <BirthDateField
              id={props.id}
              describedBy={props["aria-describedby"]}
              invalid={props["aria-invalid"]}
              value={customer.birthDate}
              onChange={(date) => set("birthDate", date)}
              locale={locale}
              labels={{
                day: t("booking.birthDay"),
                month: t("booking.birthMonth"),
                year: t("booking.birthYear"),
              }}
            />
          )}
        </Field>
      )}
      {(form.document ?? "hidden") !== "hidden" && (
        <Field
          label={t("booking.document")}
          optional={form.document === "optional"}
          error={fieldMessage(t, "document", errors["customer.document"])}
        >
          {(props) => (
            <Input
              {...props}
              maxLength={40}
              value={customer.document}
              onChange={(event) => set("document", event.target.value)}
            />
          )}
        </Field>
      )}
      {(form.gender ?? "hidden") !== "hidden" && (
        <Field
          label={t("booking.gender")}
          optional={form.gender === "optional"}
          error={fieldMessage(t, "gender", errors["customer.gender"])}
        >
          {(props) => (
            <Select
              {...props}
              value={customer.gender}
              onChange={(event) => set("gender", event.target.value)}
            >
              <option value="">{t("booking.genderPlaceholder")}</option>
              {GENDERS.map((gender) => (
                <option key={gender} value={gender}>
                  {t(`booking.genders.${gender}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      {form.questions.map((question) => (
        <QuestionField
          key={question.id}
          question={question}
          value={answers[question.id] ?? ""}
          onChange={(value) => onAnswers({ ...answers, [question.id]: value })}
          error={fieldMessage(t, "answer", errors[`answers.${question.id}`])}
        />
      ))}
      {/* Honeypot: invisible to people, bots fill it in and get rejected. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(event) => onWebsite(event.target.value)}
          />
        </label>
      </div>
    </form>
  );
}

type TeamMember = PublicCatalog["professionals"][number];

/** Lowercase and without accents, so "depilacion" finds "Depilación". */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/**
 * The services to choose from as a compact menu, two short lines each, grouped under their
 * categories (in the order the business put them, the ones without one last), with chips to
 * show one group and a search once the menu is long.
 */
function ServiceMenu({
  services,
  selectedId,
  price,
  onChoose,
}: {
  services: PublicCatalog["services"];
  selectedId: string | null;
  price: (amount: number | null) => string | null;
  onChoose: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const groups = [...new Set(services.map((item) => item.category ?? ""))].sort(
    (a, b) => Number(a === "") - Number(b === ""),
  );
  const grouped = groups.some((name) => name !== "");
  const words = plain(query).split(/\s+/).filter(Boolean);
  const matches = services.filter(
    (item) =>
      (group === null || (item.category ?? "") === group) &&
      words.every((word) =>
        plain(`${item.name} ${item.description ?? ""} ${item.category ?? ""}`).includes(word),
      ),
  );
  const sections = groups
    .map((name) => ({ name, items: matches.filter((item) => (item.category ?? "") === name) }))
    .filter((section) => section.items.length > 0);

  return (
    <div className="space-y-4">
      {services.length > 6 && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400"
            aria-hidden
          />
          <Input
            type="search"
            aria-label={t("booking.searchServices")}
            placeholder={t("booking.searchServices")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-9"
          />
        </div>
      )}
      {grouped && groups.length > 1 && (
        // One line that scrolls sideways on a phone, instead of wrapping into several.
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {[null, ...groups].map((name) => (
            <button
              key={name ?? "all"}
              type="button"
              aria-pressed={group === name}
              onClick={() => setGroup(name)}
              className={cn(
                "shrink-0 rounded-full border px-3 py-1 text-[13px] font-medium whitespace-nowrap transition-colors",
                group === name
                  ? "border-brand-600 bg-brand-600 text-on-brand"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-brand-300",
              )}
            >
              {name === null ? t("booking.allServices") : name || t("booking.otherServices")}
            </button>
          ))}
        </div>
      )}
      {sections.length === 0 ? (
        <p className="rounded-xl bg-zinc-50 p-4 text-sm text-zinc-500">
          {t("booking.noServiceMatches")}
        </p>
      ) : (
        sections.map((section) => (
          <section key={section.name}>
            {grouped && (
              <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                {section.name || t("booking.otherServices")}
              </h3>
            )}
            <ul className="divide-y divide-zinc-100 overflow-hidden rounded-2xl border border-zinc-200 bg-white">
              {section.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onChoose(item.id)}
                    className={cn(
                      "group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-brand-50/50",
                      item.id === selectedId && "bg-brand-50/60",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-medium text-zinc-900">{item.name}</span>
                        <span className="shrink-0 font-semibold text-zinc-900 tabular-nums">
                          {price(item.priceAmount)}
                        </span>
                      </div>
                      {/* One line: the whole description shows on hover. */}
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-zinc-500">
                        <Clock className="size-3 shrink-0" aria-hidden />
                        <span className="shrink-0">{formatDuration(item.durationMin)}</span>
                        {item.mode === "online" && (
                          <>
                            <span aria-hidden>·</span>
                            <Video className="size-3 shrink-0 text-brand-600" aria-hidden />
                            <span className="shrink-0 text-brand-700">{t("booking.online")}</span>
                          </>
                        )}
                        {item.description && (
                          <>
                            <span aria-hidden>·</span>
                            <span className="truncate" title={item.description}>
                              {item.description}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <ArrowRight
                      className="size-4 shrink-0 text-zinc-300 transition group-hover:translate-x-0.5 group-hover:text-brand-600"
                      aria-hidden
                    />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

/** Who to book with: their photo (or initials) and name, plus "anyone" first. */
function TeamPicker({
  label,
  anyLabel,
  members,
  value,
  onChange,
}: {
  label: string;
  anyLabel: string;
  members: TeamMember[];
  value: string | null;
  onChange: (id: string | null) => void;
}) {
  const options = [{ id: null, name: anyLabel, photoUrl: null }, ...members];
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-zinc-800">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((member) => (
          <button
            key={member.id ?? "anyone"}
            type="button"
            aria-pressed={value === member.id}
            onClick={() => onChange(member.id)}
            className={cn(
              "flex max-w-full items-center gap-2 rounded-full border py-1 pr-3.5 pl-1 text-sm transition-colors",
              value === member.id
                ? "border-brand-500 bg-brand-50 font-medium text-brand-800"
                : "border-zinc-200 bg-white text-zinc-700 hover:border-brand-300",
            )}
          >
            {member.id === null ? (
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-zinc-100 text-zinc-500">
                <Users className="size-4" aria-hidden />
              </span>
            ) : (
              <Avatar name={member.name} url={member.photoUrl} className="size-8 text-[11px]" />
            )}
            <span className="truncate">{member.name}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** A free time as the business writes it: what gets booked. */
type BusinessTime = { date: string; time: string };
/** The same time as the customer reads it, on their own day and clock. */
type ShownSlot = BusinessTime & { day: string; shown: string };

function slotInstant({ date, time }: BusinessTime, timeZone: string) {
  return zonedTimeToInstant(date, parseTime(time), timeZone);
}

/** "Lunes, 4 de enero · 16:00", on the clock of `timeZone`. */
function formatMoment(instant: number, timeZone: string, locale: string) {
  const { date, time } = instantToZoned(instant, timeZone);
  return `${formatDay(date, locale)} · ${time}`;
}

/** Whether the customer's device is on another clock than `timeZone`. */
function awayFrom(timeZone: string) {
  const now = Date.now();
  const here = instantToZoned(now, browserTimeZone());
  const there = instantToZoned(now, timeZone);
  return here.date !== there.date || here.time !== there.time;
}

/** Which clock an online service's times are on: the customer's device's, until they say. */
function TimeZonePicker({
  value,
  onChange,
  t,
  locale,
}: {
  value: string;
  onChange: (zone: string) => void;
  t: T;
  locale: string;
}) {
  const id = useId();
  const zones = useTimeZoneOptions(locale);
  return (
    <div className="mt-6">
      <label
        htmlFor={id}
        className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-zinc-600"
      >
        <Globe className="size-3.5" aria-hidden />
        {t("booking.timeZone")}
      </label>
      <Combobox
        id={id}
        value={value}
        onChange={onChange}
        options={zones}
        searchPlaceholder={t("booking.searchTimeZone")}
        emptyText={t("booking.noTimeZones")}
      />
    </div>
  );
}

function DateTimeStep({
  slug,
  catalog,
  locationId,
  serviceId,
  team,
  preferredId,
  onPreferred,
  staffId,
  onStaff,
  zone,
  onZone,
  day,
  onDay,
  chosen,
  onTime,
  t,
  locale,
}: {
  slug: string;
  catalog: PublicCatalog;
  locationId: string | null;
  serviceId: string;
  /** Professionals who do this service. */
  team: TeamMember[];
  preferredId: string | null;
  onPreferred: (id: string | null) => void;
  staffId: string | null;
  onStaff: (id: string | null) => void;
  /** The time zone times are shown in. */
  zone: string;
  /** Lets the customer change it; null when only the business's makes sense. */
  onZone: ((zone: string) => void) | null;
  /** The day open in the calendar, in `zone`. */
  day: string | null;
  onDay: (day: string) => void;
  /** The chosen time, as the business writes it. */
  chosen: BusinessTime | null;
  onTime: (slot: ShownSlot) => void;
  t: T;
  locale: string;
}) {
  const home = catalog.business.timezone;
  const today = todayIn(catalog.business.timezone);
  const lastDate = addDays(today, catalog.business.maxAdvanceDays);
  // The same limits on the customer's calendar.
  const firstDay = todayIn(zone);
  const lastDay = instantToZoned(slotInstant({ date: lastDate, time: "23:59" }, home), zone).date;
  const [month, setMonth] = useState((day ?? firstDay).slice(0, 7));

  // In another time zone, the month's edges hold times from the business's days around it.
  const margin = zone === home ? 0 : 1;
  const nextMonth = addDays(`${month}-01`, 40).slice(0, 7);
  const firstOfMonth = addDays(`${month}-01`, -margin);
  const from = firstOfMonth < today ? today : firstOfMonth;
  const lastOfMonth = addDays(`${nextMonth}-01`, margin - 1);
  const to = lastOfMonth > lastDate ? lastDate : lastOfMonth;

  const availability = useAvailability(slug, {
    locationId,
    serviceId,
    resourceId: preferredId,
    from,
    to,
    link: catalog.link?.slug ?? null,
  });
  /** The month's free times by day, both as the customer's clock says them. */
  const days = useMemo(() => {
    const shown = new Map<string, ShownSlot[]>();
    for (const [date, times] of Object.entries(availability.data?.days ?? {}).sort()) {
      for (const time of times) {
        const own = instantToZoned(slotInstant({ date, time }, home), zone);
        if (!own.date.startsWith(month)) continue;
        const slot = { date, time, day: own.date, shown: own.time };
        shown.set(own.date, [...(shown.get(own.date) ?? []), slot]);
      }
    }
    return shown;
  }, [availability.data, home, zone, month]);
  const available = useMemo(() => new Set(days.keys()), [days]);
  const times = (day && days.get(day)) || [];
  const isChosen = (slot: ShownSlot) => slot.date === chosen?.date && slot.time === chosen.time;
  // Who is free at the chosen time, in the team's order.
  const freeIds = chosen ? (availability.data?.staff[chosen.date]?.[chosen.time] ?? []) : [];
  const chosenShown = chosen && instantToZoned(slotInstant(chosen, home), zone).time;
  const free = team.filter((member) => freeIds.includes(member.id));

  // Pick the first free day of the month so times show up right away.
  useEffect(() => {
    if (!availability.data) return;
    if (day && available.has(day)) return;
    const [first] = available;
    if (first) onDay(first);
  }, [availability.data, available, day, onDay]);

  /** The chosen time stays chosen: only the clock it's read on changes. */
  const chooseZone = (value: string) => {
    onZone?.(value);
    if (!chosen) return;
    const own = instantToZoned(slotInstant(chosen, home), value);
    setMonth(own.date.slice(0, 7));
    onTime({ ...chosen, day: own.date, shown: own.time });
  };

  // On phones the times are below the calendar: choosing a day brings them into view.
  const timesRef = useRef<HTMLDivElement>(null);
  const chooseDay = (value: string) => {
    onDay(value);
    if (window.matchMedia("(width < 48rem)").matches) {
      timesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const noTimesThisMonth = availability.isSuccess && available.size === 0;

  return (
    <div className="space-y-6">
      {/* Who first, across the whole width; then the day and its times side by side. */}
      {team.length > 1 && (
        <TeamPicker
          label={t("booking.preferredLabel")}
          anyLabel={t("booking.anyProfessional")}
          members={team}
          value={preferredId}
          onChange={onPreferred}
        />
      )}
      <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <MonthCalendar
            month={month}
            onMonthChange={setMonth}
            minMonth={firstDay.slice(0, 7)}
            maxMonth={lastDay.slice(0, 7)}
            available={available}
            selected={day}
            onSelect={chooseDay}
            loading={availability.isFetching}
            locale={locale}
            labels={{ previous: t("booking.previousMonth"), next: t("booking.nextMonth") }}
          />
          {onZone ? (
            <TimeZonePicker value={zone} onChange={chooseZone} t={t} locale={locale} />
          ) : (
            awayFrom(home) && (
              <p className="mt-6 flex items-center gap-1.5 text-[13px] text-zinc-500">
                <Globe className="size-3.5" aria-hidden />
                {t("booking.localTimes", { city: zoneCity(home, locale) })}
              </p>
            )
          )}
        </div>
        <div ref={timesRef} className="scroll-mt-4">
          {noTimesThisMonth ? (
            <p className="rounded-xl bg-zinc-50 p-4 text-sm text-zinc-500">
              {t("booking.noTimesMonth")}
            </p>
          ) : day ? (
            <>
              <p className="mb-3 text-sm font-medium text-zinc-900 first-letter:uppercase">
                {formatDay(day, locale)}
              </p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-3">
                {times.map((slot) => (
                  <button
                    key={`${slot.date} ${slot.time}`}
                    type="button"
                    onClick={() => onTime(slot)}
                    aria-pressed={isChosen(slot)}
                    className={cn(
                      "h-12 rounded-xl border text-[15px] font-medium tabular-nums transition-colors sm:h-10 sm:text-sm",
                      isChosen(slot)
                        ? "border-brand-600 bg-brand-600 text-on-brand"
                        : "border-zinc-200 bg-white text-zinc-800 hover:border-brand-300 hover:bg-brand-50/40",
                    )}
                  >
                    {slot.shown}
                  </button>
                ))}
              </div>
              {/* With "anyone", say who is free at that time and let them choose. */}
              {chosenShown && preferredId === null && free.length > 1 && (
                <div className="mt-5 rounded-2xl bg-zinc-50 p-4">
                  <TeamPicker
                    label={t("booking.whoAtTime", { time: chosenShown })}
                    anyLabel={t("booking.anyone")}
                    members={free}
                    value={staffId}
                    onChange={onStaff}
                  />
                </div>
              )}
              {chosenShown && preferredId === null && free.length === 1 && (
                <p className="mt-5 rounded-2xl bg-zinc-50 p-4 text-sm text-zinc-600">
                  {t("booking.onlyOneFree", { name: free[0]?.name })}
                </p>
              )}
            </>
          ) : (
            availability.isPending && <Spinner />
          )}
        </div>
      </div>
    </div>
  );
}

function Summary({
  rows,
  total,
  paid,
  t,
}: {
  rows: { label: string; value: string; money?: boolean }[];
  /** `null` for a free service: nothing to pay, nothing to show. */
  total: string | null;
  /** What's paid online, instead of everything at the business. */
  paid?: { label: string; amount: string; rest: number; currency: string };
  t: T;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-200">
      <dl className="divide-y divide-zinc-100">
        {rows.map((row) => (
          <div
            key={row.label}
            className={cn(
              "px-4 py-3 text-sm sm:px-5",
              // A long answer reads better under its question than squeezed beside it.
              row.value.length > 60 ? "space-y-1" : "flex justify-between gap-4",
            )}
          >
            <dt className="text-zinc-500">{row.label}</dt>
            <dd
              className={cn(
                "min-w-0 font-medium break-words whitespace-pre-line text-zinc-900",
                row.money && "shrink-0 whitespace-nowrap tabular-nums",
                row.value.length <= 60 && "text-right",
                !row.value.includes("@") && "first-letter:uppercase",
              )}
            >
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      {total !== null && (
        <div className="flex items-center justify-between border-t border-zinc-200 bg-zinc-50 px-5 py-4">
          <div>
            <span className="font-medium text-zinc-900">{t("booking.total")}</span>
            {!paid && <p className="text-xs text-zinc-500">{t("booking.payAtBusiness")}</p>}
          </div>
          <span className="text-xl font-semibold text-zinc-900 tabular-nums">{total}</span>
        </div>
      )}
      {paid && (
        <div className="flex items-center justify-between gap-3 border-t border-zinc-200 px-5 py-3">
          <div>
            <span className="text-sm font-medium text-zinc-900">{paid.label}</span>
            {paid.rest > 0 && (
              <p className="text-xs text-zinc-500">
                {t("booking.payRest", { amount: formatPrice(paid.rest, paid.currency) })}
              </p>
            )}
          </div>
          <span className="shrink-0 font-semibold whitespace-nowrap text-zinc-900 tabular-nums">
            {paid.amount}
          </span>
        </div>
      )}
    </div>
  );
}

/** Where paying online is optional: now, or at the business. */
function PayChoice({
  payNow,
  onChange,
  amount,
  t,
}: {
  payNow: boolean;
  onChange: (payNow: boolean) => void;
  amount: string;
  t: T;
}) {
  const options = [
    { value: true, title: t("booking.payChoiceNow"), body: amount },
    { value: false, title: t("booking.payChoiceLater"), body: t("booking.payChoiceLaterBody") },
  ];
  return (
    <fieldset className="mt-4 grid gap-2 sm:grid-cols-2">
      <legend className="sr-only">{t("booking.payChoiceTitle")}</legend>
      {options.map((option) => (
        <label
          key={String(option.value)}
          className={cn(
            "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-sm transition-colors",
            payNow === option.value
              ? "border-brand-500 ring-1 ring-brand-500"
              : "border-zinc-200 hover:border-zinc-300",
          )}
        >
          <input
            type="radio"
            name="pay-choice"
            className="mt-0.5 accent-brand-600"
            checked={payNow === option.value}
            onChange={() => onChange(option.value)}
          />
          <span>
            <span className="block font-medium text-zinc-900">{option.title}</span>
            <span className="block text-[13px] text-zinc-500">{option.body}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Who to pay with, when the business offers more than one. */
function PayMethodChoice({
  methods,
  chosen,
  onChange,
  t,
}: {
  methods: { provider: PaymentProvider; testMode: boolean }[];
  chosen: PaymentProvider;
  onChange: (provider: PaymentProvider) => void;
  t: T;
}) {
  return (
    <fieldset className="mt-4">
      <legend className="mb-2 text-sm font-medium text-zinc-800">
        {t("booking.payMethodTitle")}
      </legend>
      <div className="grid gap-2">
        {methods.map(({ provider, testMode }) => (
          <label
            key={provider}
            className={cn(
              "flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-sm transition-colors",
              chosen === provider
                ? "border-brand-500 ring-1 ring-brand-500"
                : "border-zinc-200 hover:border-zinc-300",
            )}
          >
            <input
              type="radio"
              name="pay-method"
              className="mt-0.5 accent-brand-600"
              checked={chosen === provider}
              onChange={() => onChange(provider)}
            />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 font-medium text-zinc-900">
                {t(`booking.payMethods.${provider}`)}
                {testMode && <Badge tone="warning">{t("booking.payTest")}</Badge>}
              </span>
              <span className="block text-[13px] text-zinc-500">
                {t(`booking.payMethodHints.${provider}`)}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Factus Pay: a QR to scan with the bank's app, or a Bre-B key to copy into it. */
function PayByQr({
  qrImage,
  brebKey,
  declined,
  amount,
  until,
  t,
}: {
  qrImage: string;
  brebKey: string | null;
  declined: boolean;
  amount: string;
  until: string;
  t: T;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col items-center">
      <h2 className="text-xl font-semibold text-zinc-900">{t("booking.qrTitle", { amount })}</h2>
      {declined && (
        <div className="mt-4">
          <Alert>{t("booking.qrRetry")}</Alert>
        </div>
      )}
      <p className="mt-2 text-sm text-zinc-500">{t("booking.qrBody", { time: until })}</p>
      <img
        src={qrImage}
        alt={t("booking.qrAlt", { amount })}
        className="mt-5 size-60 rounded-xl border border-zinc-200 bg-[#fff] object-contain p-3"
      />
      <a
        href={qrImage}
        download="factus-pay-qr.png"
        className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"
      >
        <Download className="size-4" aria-hidden />
        {t("booking.qrDownload")}
      </a>
      {brebKey && (
        <div className="mt-5 w-full text-left">
          <p className="mb-1.5 text-sm font-medium text-zinc-800">{t("booking.brebKey")}</p>
          <CopyField label={t("booking.brebKey")} value={brebKey} />
          <p className="mt-1.5 text-[13px] text-zinc-500">{t("booking.brebKeyHint", { amount })}</p>
        </div>
      )}
      <p className="mt-6 flex items-center gap-2 text-[13px] text-zinc-500" role="status">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        {t("booking.qrWaiting")}
      </p>
    </div>
  );
}

/** The page customers come back to from paying: it follows the payment until it's decided. */
function PaymentResult({
  slug,
  business,
  paymentId,
  showLocation,
  timeZone,
  t,
  locale,
  onAgain,
}: {
  slug: string;
  business: CalendarBusiness;
  paymentId: string;
  showLocation: boolean;
  timeZone: string;
  t: T;
  locale: string;
  onAgain: () => void;
}) {
  const state = usePaymentState(slug, paymentId);
  const cancel = useCancelPayment(slug, paymentId);
  if (state.isPending) return <Spinner className="py-24" />;
  const payment = state.data?.payment;
  const appointment = state.data?.appointment;
  if (payment?.status === "paid" && appointment) {
    return (
      <BookingDone
        appointment={appointment}
        business={business}
        paid={payment.amount}
        timeZone={timeZone}
        showLocation={showLocation}
        t={t}
        locale={locale}
        onAgain={onAgain}
      />
    );
  }
  if (payment?.status === "pending") {
    // A deadline in a few minutes: on the clock in front of them.
    const until = instantToZoned(Date.parse(payment.expiresAt), browserTimeZone()).time;
    return (
      <div className="flex flex-col items-center px-5 py-14 text-center sm:px-8">
        {payment.qrImage ? (
          <PayByQr
            qrImage={payment.qrImage}
            brebKey={payment.brebKey}
            declined={payment.declined}
            amount={formatPrice(payment.amount, payment.currency)}
            until={until}
            t={t}
          />
        ) : payment.declined ? (
          <>
            <span className="grid size-14 place-items-center rounded-full bg-red-100 text-red-600">
              <X className="size-7" strokeWidth={3} aria-hidden />
            </span>
            <h2 className="mt-5 text-xl font-semibold text-zinc-900">
              {t("booking.paymentDeclinedTitle")}
            </h2>
            <p className="mt-2 max-w-sm text-sm text-zinc-500">
              {t("booking.paymentDeclinedBody")}
            </p>
          </>
        ) : (
          <>
            <LoaderCircle className="size-9 animate-spin text-brand-600" aria-hidden />
            <h2 className="mt-5 text-xl font-semibold text-zinc-900">
              {t("booking.paymentWaitingTitle")}
            </h2>
            <p className="mt-2 max-w-sm text-sm text-zinc-500">
              {payment.provider !== "mercadopago" && Date.parse(payment.expiresAt) <= Date.now()
                ? t("booking.paymentExpiredBody")
                : t("booking.paymentWaitingBody", { time: until })}
            </p>
          </>
        )}
        {payment.checkoutUrl && (
          <a
            href={payment.checkoutUrl}
            className={buttonClass({ variant: "secondary", className: "mt-6" })}
          >
            <CreditCard className="size-4" aria-hidden />
            {t("booking.paymentGoPay")}
          </a>
        )}
        <button
          type="button"
          className="mt-4 text-sm font-medium text-zinc-500 hover:text-zinc-800 disabled:opacity-50"
          disabled={cancel.isPending}
          onClick={() =>
            cancel.mutate(undefined, {
              onSuccess: ({ payment: closed }) => {
                if (closed.status === "abandoned") onAgain();
              },
            })
          }
        >
          {t("booking.paymentCancel")}
        </button>
      </div>
    );
  }
  if (payment?.status === "unresolved" || payment?.status === "resolved") {
    // The money arrived but the appointment isn't booked: only the business can settle it.
    return (
      <div className="flex flex-col items-center px-5 py-14 text-center sm:px-8">
        <span className="grid size-14 place-items-center rounded-full bg-amber-100 text-amber-600">
          <Clock className="size-7" aria-hidden />
        </span>
        <h2 className="mt-5 text-xl font-semibold text-zinc-900">
          {t(
            payment.status === "resolved"
              ? "booking.paymentResolvedTitle"
              : "booking.paymentUnresolvedTitle",
          )}
        </h2>
        <p className="mt-2 max-w-sm text-sm text-zinc-500">
          {t(
            payment.status === "resolved"
              ? "booking.paymentResolvedBody"
              : "booking.paymentUnresolvedBody",
            { business: business.name },
          )}
        </p>
        {appointment && (
          <p className="mt-3 text-sm font-medium text-zinc-900">
            {t("booking.paymentReference", { code: appointment.code })}
          </p>
        )}
        {business.phone && (
          <a
            href={`tel:${business.phone}`}
            className={buttonClass({ variant: "secondary", className: "mt-6" })}
          >
            {formatPhone(business.phone)}
          </a>
        )}
        <Button className="mt-4" onClick={onAgain}>
          <RotateCcw className="size-4" aria-hidden />
          {t("booking.bookAgain")}
        </Button>
      </div>
    );
  }
  if (payment?.status === "refunding" || payment?.status === "refunded") {
    return (
      <div className="flex flex-col items-center px-5 py-14 text-center sm:px-8">
        <span className="grid size-14 place-items-center rounded-full bg-amber-100 text-amber-600">
          <RotateCcw className="size-7" aria-hidden />
        </span>
        <h2 className="mt-5 text-xl font-semibold text-zinc-900">
          {t("booking.paymentRefundTitle")}
        </h2>
        <p className="mt-2 max-w-sm text-sm text-zinc-500">
          {t("booking.paymentRefundBody", {
            amount: formatPrice(payment.amount, payment.currency),
          })}
        </p>
        <Button className="mt-6" onClick={onAgain}>
          <RotateCcw className="size-4" aria-hidden />
          {t("booking.bookAgain")}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center px-5 py-14 text-center sm:px-8">
      <span className="grid size-14 place-items-center rounded-full bg-red-100 text-red-600">
        <X className="size-7" strokeWidth={3} aria-hidden />
      </span>
      <h2 className="mt-5 text-xl font-semibold text-zinc-900">
        {t("booking.paymentFailedTitle")}
      </h2>
      <p className="mt-2 max-w-sm text-sm text-zinc-500">{t("booking.paymentFailedBody")}</p>
      <Button className="mt-6" onClick={onAgain}>
        <RotateCcw className="size-4" aria-hidden />
        {t("booking.bookAgain")}
      </Button>
    </div>
  );
}

/** What the calendar buttons need about the business. */
type CalendarBusiness = { slug: string; name: string; phone: string | null };

/**
 * "Add to my calendar": Google's and Outlook's new event page filled in, and for Apple's
 * calendar and the others the event file from the server, which they open ready to save.
 */
function AddToCalendar({
  appointment,
  business,
  t,
  locale,
}: {
  appointment: BookedAppointment;
  business: CalendarBusiness;
  t: T;
  locale: string;
}) {
  const event = appointmentEvent({
    id: appointment.id,
    code: appointment.code,
    businessName: business.name,
    businessPhone: business.phone ? formatPhone(business.phone) : null,
    serviceName: appointment.serviceName,
    resourceName: appointment.resourceName,
    location: appointment.location,
    meetingUrl: appointment.meetingUrl,
    startsAt: appointment.startsAt,
    endsAt: appointment.endsAt,
    language: locale,
  });
  const links = [
    { key: "google", label: "Google", href: googleCalendarUrl(event) },
    { key: "outlook", label: "Outlook", href: outlookCalendarUrl(event) },
    {
      key: "apple",
      label: t("booking.calendarApple"),
      href: `/api/public/businesses/${encodeURIComponent(business.slug)}/appointments/${appointment.code}/calendar.ics`,
    },
  ];
  return (
    <div className="mt-6 w-full max-w-md">
      <p className="flex items-center justify-center gap-1.5 text-sm font-medium text-zinc-700">
        <CalendarPlus className="size-4 text-brand-600" aria-hidden />
        {t("booking.addToCalendar")}
      </p>
      <div className="mt-2.5 grid grid-cols-3 gap-2">
        {links.map((link) => (
          <a
            key={link.key}
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ variant: "secondary", className: "w-full px-2 text-[13px]" })}
          >
            {link.label}
          </a>
        ))}
      </div>
    </div>
  );
}

function BookingDone({
  appointment,
  business,
  paid,
  timeZone,
  showLocation,
  t,
  locale,
  onAgain,
}: {
  appointment: BookedAppointment;
  business: CalendarBusiness;
  /** How much was paid online, when it was. */
  paid?: number;
  /** The business's, for appointments that don't have the customer's own. */
  timeZone: string;
  showLocation: boolean;
  t: T;
  locale: string;
  onAgain: () => void;
}) {
  return (
    <div className="flex flex-col items-center px-5 py-10 text-center sm:px-8">
      <span className="grid size-14 place-items-center rounded-full bg-emerald-100 text-emerald-600">
        <Check className="size-7" strokeWidth={3} aria-hidden />
      </span>
      <h2 className="mt-5 text-xl font-semibold text-zinc-900">{t("booking.doneTitle")}</h2>
      <p className="mt-2 max-w-sm text-sm text-zinc-500">
        {t(paid ? "booking.donePaidBody" : "booking.doneBody")}
      </p>
      <div className="mt-5 rounded-xl border border-dashed border-zinc-300 px-6 py-3">
        <p className="text-xs font-medium text-zinc-500">{t("booking.code")}</p>
        <p className="mt-0.5 font-mono text-2xl font-semibold tracking-[0.2em] text-zinc-900">
          {appointment.code}
        </p>
      </div>
      {appointment.mode === "online" && (
        <div className="mt-5 w-full max-w-md rounded-xl border border-brand-100 bg-brand-50 px-4 py-3 text-left">
          <p className="flex items-center gap-1.5 text-sm font-medium text-brand-700">
            <Video className="size-4" aria-hidden />
            {t("booking.onlinePlace")}
          </p>
          {appointment.meetingUrl ? (
            <>
              <p className="mt-1 truncate text-[13px] text-brand-700/80">
                {appointment.meetingUrl}
              </p>
              <a
                href={appointment.meetingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass({ size: "sm", className: "mt-3 w-full" })}
              >
                {t("booking.joinMeeting")}
              </a>
            </>
          ) : (
            <p className="mt-1 text-[13px] text-brand-700/80">{t("booking.meetingSoon")}</p>
          )}
        </div>
      )}
      {appointment.formToken && (
        <div className="mt-5 w-full max-w-md rounded-xl border border-brand-100 bg-brand-50 px-4 py-3 text-left">
          <p className="text-sm font-medium text-brand-700">{t("serviceForms.public.pending")}</p>
          <p className="mt-1 text-[13px] text-brand-700/80">{t("serviceForms.public.keepLink")}</p>
          <a
            href={`/f/${appointment.formToken}`}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ size: "sm", className: "mt-3 w-full" })}
          >
            {t("serviceForms.public.fill")}
          </a>
        </div>
      )}
      <AddToCalendar appointment={appointment} business={business} t={t} locale={locale} />
      <div className="mt-7 w-full max-w-md text-left">
        <Summary
          rows={[
            ...(appointment.mode === "online"
              ? []
              : showLocation
                ? [
                    {
                      label: t("booking.location"),
                      value: [appointment.location.name, appointment.location.address]
                        .filter(Boolean)
                        .join(" · "),
                    },
                  ]
                : []),
            {
              label: t("booking.date"),
              value: formatMoment(
                Date.parse(appointment.startsAt),
                appointment.customerTimeZone ?? timeZone,
                locale,
              ),
            },
            ...(appointment.customerTimeZone
              ? [
                  {
                    label: t("booking.timeZone"),
                    value: zoneCity(appointment.customerTimeZone, locale),
                  },
                ]
              : []),
            ...(appointment.resourceName
              ? [{ label: t("booking.professional"), value: appointment.resourceName }]
              : []),
            { label: t("booking.service"), value: appointment.serviceName },
            ...(appointment.onlineTip
              ? [
                  {
                    label: t("onlineTips.paid"),
                    money: true,
                    value: formatPrice(appointment.onlineTip, appointment.currency),
                  },
                ]
              : []),
            ...(appointment.discountAmount > 0
              ? [
                  {
                    label: t("booking.discount"),
                    money: true,
                    value: `−${formatPrice(appointment.discountAmount, appointment.currency)}`,
                  },
                ]
              : []),
          ]}
          total={
            appointment.priceAmount === 0
              ? null
              : appointment.priceAmount === null
                ? t("services.priceOnRequest")
                : formatPrice(
                    appointment.priceAmount -
                      appointment.discountAmount +
                      (appointment.onlineTip ?? 0),
                    appointment.currency,
                  )
          }
          paid={
            paid
              ? {
                  label: t("booking.paidOnline"),
                  amount: formatPrice(paid, appointment.currency),
                  rest:
                    (appointment.priceAmount ?? 0) -
                    appointment.discountAmount +
                    (appointment.onlineTip ?? 0) -
                    paid,
                  currency: appointment.currency,
                }
              : undefined
          }
          t={t}
        />
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Button variant="ghost" onClick={onAgain}>
          <RotateCcw className="size-4" aria-hidden />
          {t("booking.bookAgain")}
        </Button>
      </div>
    </div>
  );
}

/** "¿Tienes un código de descuento?": checked against the chosen service before booking. */
function GiftCodeBox({
  slug,
  serviceId,
  applied,
  onApply,
  t,
}: {
  slug: string;
  serviceId: string;
  applied: { code: string; discountAmount: number } | null;
  onApply: (gift: { code: string; discountAmount: number } | null) => void;
  t: T;
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const check = useGiftCodeCheck(slug);

  if (applied) {
    return (
      <p className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-brand-50/60 px-4 py-3 text-sm">
        <span className="text-zinc-700">{t("booking.codeApplied", { code: applied.code })}</span>
        <button
          type="button"
          className="font-medium text-brand-700 hover:underline"
          onClick={() => onApply(null)}
        >
          {t("booking.removeCode")}
        </button>
      </p>
    );
  }
  if (!open) {
    return (
      <button
        type="button"
        className="mt-4 text-sm font-medium text-brand-700 hover:underline"
        onClick={() => setOpen(true)}
      >
        {t("booking.haveCode")}
      </button>
    );
  }
  const apply = () => {
    if (!code.trim()) return;
    check.mutate(
      { code, serviceId },
      {
        onSuccess: (result) =>
          onApply({ code: result.code, discountAmount: result.discountAmount }),
      },
    );
  };
  const problem =
    check.error instanceof ApiError
      ? check.error.code === "gift_card_unusable"
        ? t(
            `booking.codeStates.${check.error.fields.code ?? "inactive"}` as "booking.codeStates.inactive",
          )
        : check.error.code === "gift_card_not_found"
          ? t("booking.codeNotFound")
          : t("errors.unknown_error")
      : null;
  return (
    <div className="mt-4 space-y-2">
      <div className="flex gap-2">
        <Input
          aria-label={t("booking.codePlaceholder")}
          placeholder={t("booking.codePlaceholder")}
          className="font-mono uppercase"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              apply();
            }
          }}
        />
        <Button variant="secondary" onClick={apply} loading={check.isPending}>
          {t("booking.applyCode")}
        </Button>
      </div>
      {problem && <p className="text-[13px] text-red-600">{problem}</p>}
    </div>
  );
}
