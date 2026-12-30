import {
  EVENT_DETAIL_LABELS,
  EVENT_DETAILS,
  type EventDetails,
  formatPrice,
  questionDetail,
} from "@openturnly/core";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useClickOutside, useDropdownPosition } from "../../components/combobox.tsx";
import { SaveBar, SettingsCard } from "../../components/controls.tsx";
import { GoogleLogo } from "../../components/google-logo.tsx";
import { toast } from "../../components/toast.tsx";
import { Button } from "../../components/ui.tsx";
import { useBusinessCalendars, useUpdateBusiness } from "../../lib/businesses.ts";
import { errorMessage } from "../../lib/forms.ts";
import { useBusinessContext } from "./business.tsx";

/** The same choices written the same way, whatever order they were made in. */
function plain({ hidden, labels }: EventDetails) {
  return JSON.stringify([[...hidden].sort(), Object.entries(labels).sort()]);
}

/**
 * What the events in people's Google Calendar say about an appointment, shown as the event
 * itself: a menu ticks which details and booking form questions it has, and each name is
 * changed right there. Shown once someone in the business has connected their calendar.
 */
export function EventDetailsCard() {
  const { t } = useTranslation();
  const { business } = useBusinessContext();
  const calendars = useBusinessCalendars(business.id);
  const update = useUpdateBusiness(business.id);
  const [details, setDetails] = useState(business.eventDetails);
  const [editing, setEditing] = useState<string | null>(null);

  if (!calendars.data?.connected) return null;

  // Events are written in the business's language, not in the one the panel is read in.
  const names = EVENT_DETAIL_LABELS[business.locale === "en" ? "en" : "es"];
  const samples: Record<(typeof EVENT_DETAILS)[number], string> = {
    business: business.name,
    customer: "Ana Pérez",
    phone: "+57 300 1234567",
    email: "ana@example.com",
    service: t("eventDetails.samples.service"),
    professional: "Juan Gómez",
    location: business.address || t("eventDetails.samples.location"),
    meeting: "https://meet.google.com/abc-defg-hij",
    price: formatPrice(50_000, business.currency),
    code: "K7MPQ2",
    agenda: `${window.location.origin}/admin/…`,
  };
  const questions = business.bookingForm.questions.map((question) => ({
    key: questionDetail(question.id),
    name: question.label,
    sample: question.options?.[0] ?? t("eventDetails.samples.answer"),
    when: t("eventDetails.when.question"),
  }));
  const own = EVENT_DETAILS
    // A calendar made for one business already says which it is.
    .filter((key) => key !== "business" || calendars.data.main)
    .map((key) => ({
      key: key as string,
      name: names[key],
      sample: samples[key],
      when:
        key === "location" || key === "meeting" || key === "agenda" || key === "price"
          ? t(`eventDetails.when.${key}`)
          : undefined,
    }));
  // The order they have in the event: the link to the agenda closes it.
  const rows = [...own.slice(0, -1), ...questions, ...own.slice(-1)];

  const shown = (key: string) => !details.hidden.includes(key);
  const label = (row: { key: string; name: string }) => details.labels[row.key]?.trim() || row.name;
  const show = (key: string, on: boolean) =>
    setDetails((current) => ({
      ...current,
      hidden: on ? current.hidden.filter((item) => item !== key) : [...current.hidden, key],
    }));
  const rename = (key: string, value: string) =>
    setDetails((current) => ({ ...current, labels: { ...current.labels, [key]: value } }));
  // A name left blank, or the same as the usual one, isn't a change.
  const chosen: EventDetails = {
    hidden: details.hidden,
    labels: Object.fromEntries(
      Object.entries(details.labels)
        .map(([key, value]) => [key, value.trim()] as const)
        .filter(([key, value]) => value && value !== rows.find((row) => row.key === key)?.name),
    ),
  };

  const save = () => {
    update.mutate(
      { eventDetails: chosen },
      {
        onSuccess: (saved) => {
          setDetails(saved.eventDetails);
          toast.success(t("common.saved"));
        },
        onError: (error) => toast.error(errorMessage(t, error)),
      },
    );
  };

  const visible = rows.filter((row) => shown(row.key));
  return (
    <div>
      <SettingsCard
        title={t("eventDetails.title")}
        description={t("eventDetails.hint")}
        action={
          <DetailsMenu
            rows={rows.map((row) => ({ ...row, name: label(row), on: shown(row.key) }))}
            onToggle={show}
          />
        }
      >
        <div className="max-w-xl rounded-lg border border-zinc-200 px-4 py-3">
          <p className="flex items-center gap-2 text-sm font-medium text-zinc-900">
            <GoogleLogo className="size-4 shrink-0" />
            <span className="truncate">
              {calendars.data.main
                ? `${business.name} · ${samples.customer}`
                : `${samples.customer} · ${samples.service}`}
            </span>
          </p>
          {visible.length === 0 ? (
            <p className="mt-2 text-[13px] text-zinc-500">{t("eventDetails.empty")}</p>
          ) : (
            <ul className="mt-2 text-[13px] leading-6 text-zinc-600">
              {visible.map((row) => (
                <li key={row.key} className="[overflow-wrap:anywhere]">
                  {editing === row.key ? (
                    <input
                      // biome-ignore lint/a11y/noAutofocus: opened by clicking the name it edits.
                      autoFocus
                      value={details.labels[row.key] ?? row.name}
                      placeholder={row.name}
                      maxLength={80}
                      aria-label={t("eventDetails.rename", { name: row.name })}
                      onFocus={(event) => event.target.select()}
                      onChange={(event) => rename(row.key, event.target.value)}
                      onBlur={() => setEditing(null)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === "Escape") setEditing(null);
                      }}
                      className="h-6 w-48 rounded border border-brand-500 bg-white px-1.5 text-zinc-900 outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      title={t("eventDetails.rename", { name: label(row) })}
                      onClick={() => setEditing(row.key)}
                      className="font-medium text-zinc-900 underline decoration-zinc-300 decoration-dotted underline-offset-4 hover:text-brand-700 hover:decoration-brand-700"
                    >
                      {label(row)}
                    </button>
                  )}
                  : {row.sample}
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="-mt-2 text-[13px] text-zinc-500">{t("eventDetails.guest")}</p>
      </SettingsCard>
      <SaveBar
        dirty={plain(chosen) !== plain(business.eventDetails)}
        saving={update.isPending}
        onSave={save}
        onDiscard={() => {
          setDetails(business.eventDetails);
          setEditing(null);
        }}
      />
    </div>
  );
}

/** The button that opens the list of details, each with a tick. */
function DetailsMenu({
  rows,
  onToggle,
}: {
  rows: { key: string; name: string; when?: string; on: boolean }[];
  onToggle: (key: string, on: boolean) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const position = useDropdownPosition(open, trigger, 288);
  useClickOutside(open, [trigger, panel], () => setOpen(false));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the list from any of its boxes.
    <div
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <Button
        ref={trigger}
        variant="secondary"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {t("eventDetails.choose")}
        <span className="text-zinc-400 tabular-nums">
          {rows.filter((row) => row.on).length}/{rows.length}
        </span>
        <ChevronDown className="size-3.5 text-zinc-400" aria-hidden />
      </Button>
      {open && (
        <div
          ref={panel}
          style={position}
          className="z-50 max-h-[19rem] overflow-y-auto rounded-lg border border-zinc-200 bg-white p-1 shadow-lg"
        >
          {rows.map((row) => (
            <label
              key={row.key}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm hover:bg-zinc-50"
            >
              <input
                type="checkbox"
                className="size-4 shrink-0 rounded border-zinc-300 accent-brand-600"
                checked={row.on}
                onChange={(event) => onToggle(row.key, event.target.checked)}
              />
              <span className="min-w-0 flex-1 truncate text-zinc-800">{row.name}</span>
              {row.when && <span className="shrink-0 text-xs text-zinc-400">{row.when}</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
