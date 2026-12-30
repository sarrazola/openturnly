import { addDays, instantToZoned, parseTime, zonedTimeToInstant } from "@openturnly/core";
import { CalendarPlus, Lock, Plus } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { OutsideBusy } from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { useBusinessContext } from "./business.tsx";

/** A free half hour of the week and day views, or with no time, a day of the month. */
export type Slot = { date: string; time: string | null };

/** Tells one busy stretch from another; the calendar's events carry it in `data-busy`. */
export const busyKey = (busy: OutsideBusy) =>
  `busy-${busy.resourceId}-${busy.startsAt}-${busy.endsAt}`;

/** Where something floats, in viewport pixels. */
type Anchor = { left: number; top: number; width: number; height: number };

type Found = { slot: Slot; anchor: Anchor; busyId?: string };

const SLOT_MIN = 30;

const contains = (rect: DOMRect, x: number, y: number) =>
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

/**
 * The slot under the pointer. FullCalendar draws a day's column and an hour's row as separate
 * layers, so the cell is where they cross; both carry their date and time.
 */
function slotAt(root: HTMLElement, event: MouseEvent): Found | null {
  const target = event.target instanceof Element ? event.target : null;
  // Someone's busy hours say whose they are, and may leave others free; an appointment or a
  // block answers to the click itself.
  const card = target?.closest(".fc-event");
  const busyId = card?.querySelector<HTMLElement>("[data-busy]")?.dataset.busy;
  if (!busyId && (card || target?.closest("a, button"))) return null;
  const { clientX: x, clientY: y } = event;
  const under = (selector: string) =>
    [...root.querySelectorAll<HTMLElement>(selector)].find((element) =>
      contains(element.getBoundingClientRect(), x, y),
    );

  const day = under("td.fc-daygrid-day[data-date]");
  if (day?.dataset.date) {
    const { left, top, width, height } = day.getBoundingClientRect();
    return {
      slot: { date: day.dataset.date, time: null },
      anchor: { left, top, width, height },
      busyId,
    };
  }
  const column = under("td.fc-timegrid-col[data-date]");
  const row = under("td.fc-timegrid-slot-lane[data-time]");
  if (!column?.dataset.date || !row?.dataset.time) return null;
  const across = column.getBoundingClientRect();
  const down = row.getBoundingClientRect();
  return {
    slot: { date: column.dataset.date, time: row.dataset.time.slice(0, 5) },
    anchor: { left: across.left, top: down.top, width: across.width, height: down.height },
    busyId,
  };
}

/**
 * Makes the calendar's empty space clickable: the slot under the pointer lights up, and
 * clicking it offers what can be done there. Time that has passed does nothing, and time when
 * everyone shown is busy in their own calendar only says so. Everything here is also behind the page's buttons, which is how the keyboard gets to it.
 */
export function ClickableSlots({
  disabled,
  onAppointment,
  onBlock,
  busy = [],
  people,
  children,
}: {
  disabled: boolean;
  onAppointment: (slot: Slot) => void;
  onBlock: (slot: Slot) => void;
  /** Hours taken in people's own calendars, shown or not: clicking one says whose it is. */
  busy?: OutsideBusy[];
  /** Who could be booked from what's on screen; `null` is a business without professionals. */
  people: (string | null)[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { business } = useBusinessContext();
  const root = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<Found | null>(null);
  const [opened, setOpened] = useState<Found | null>(null);

  const usable = (event: MouseEvent) => {
    if (disabled || !root.current) return null;
    const found = slotAt(root.current, event);
    if (!found) return null;
    const now = instantToZoned(Date.now(), business.timezone);
    const { date, time } = found.slot;
    if (date < now.date) return null;
    // The half hour going on still counts.
    if (date === now.date && time && parseTime(time) + SLOT_MIN <= parseTime(now.time)) return null;
    return found;
  };

  /** Whose busy hours are there, and whether someone else is free then. */
  const lookAt = ({ slot, busyId }: Found) => {
    const clicked = busyId ? busy.find((item) => busyKey(item) === busyId) : undefined;
    const from = slot.time
      ? zonedTimeToInstant(slot.date, parseTime(slot.time), business.timezone)
      : null;
    // The whole half hour; with only a part taken, the rest can still be booked.
    const covering =
      from === null
        ? []
        : busy.filter(
            (item) =>
              Date.parse(item.startsAt) <= from &&
              Date.parse(item.endsAt) >= from + SLOT_MIN * 60_000,
          );
    const isFree = (person: string | null) =>
      clicked?.resourceId !== person && !covering.some((item) => item.resourceId === person);
    const bookable = people.some(isFree);
    return {
      bookable,
      about:
        clicked ??
        (bookable ? undefined : covering.find((item) => people.includes(item.resourceId))),
    };
  };

  const shown = opened ?? hovered;
  const canBook = shown !== null && lookAt(shown).bookable;
  const about = opened ? lookAt(opened).about : undefined;
  const timeOf = (iso: string) => instantToZoned(Date.parse(iso), business.timezone).time;
  const midnight = (date: string) => zonedTimeToInstant(date, 0, business.timezone);
  const allDay =
    about &&
    opened &&
    Date.parse(about.startsAt) <= midnight(opened.slot.date) &&
    Date.parse(about.endsAt) >= midnight(addDays(opened.slot.date, 1));
  const box = root.current?.getBoundingClientRect();

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the page's buttons, which the keyboard reaches.
    // biome-ignore lint/a11y/useKeyWithClickEvents: same.
    <div
      ref={root}
      className="relative"
      onMouseMove={(event) => {
        const next = usable(event);
        setHovered((current) =>
          current?.slot.date === next?.slot.date &&
          current?.slot.time === next?.slot.time &&
          current?.anchor.top === next?.anchor.top
            ? current
            : next,
        );
      }}
      onMouseLeave={() => setHovered(null)}
      onClick={(event) => setOpened(usable(event))}
    >
      {children}
      {shown && canBook && box && (
        <div
          aria-hidden
          className="pointer-events-none absolute z-[4] flex items-center gap-1 rounded-md border border-brand-300 bg-brand-50/70 px-1.5 text-[11px] font-medium text-brand-700 tabular-nums"
          style={{
            left: shown.anchor.left - box.left + 1,
            top: shown.anchor.top - box.top + 1,
            width: shown.anchor.width - 2,
            height: shown.anchor.height - 2,
          }}
        >
          <Plus className="size-3 shrink-0" />
          {shown.slot.time}
        </div>
      )}
      {opened && (
        <Popover anchor={opened.anchor} onClose={() => setOpened(null)}>
          {about && (
            <div className="w-60 px-4 py-3 text-[13px] text-zinc-500">
              <p className="font-medium text-zinc-900">
                {[t("agenda.busy.title"), about.resourceName].filter(Boolean).join(" · ")}
              </p>
              <p className="tabular-nums">
                {allDay
                  ? t("agenda.busy.allDay")
                  : `${timeOf(about.startsAt)} – ${timeOf(about.endsAt)}`}
              </p>
              <p className="mt-1">{t("agenda.busy.note")}</p>
            </div>
          )}
          {canBook && (
            <div role="menu" className={cn("min-w-48 p-1.5", about && "border-t border-zinc-100")}>
              {(
                [
                  [CalendarPlus, t("agenda.newAppointment"), onAppointment],
                  [Lock, t("agenda.block.action"), onBlock],
                ] as const
              ).map(([Icon, label, choose]) => (
                <button
                  key={label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpened(null);
                    choose(opened.slot);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-zinc-700 outline-none hover:bg-zinc-100 focus-visible:bg-zinc-100"
                >
                  <Icon className="size-4 text-zinc-400" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}

/**
 * A small panel next to `anchor`, kept inside the window. Escape, a click outside or
 * scrolling closes it.
 */
function Popover({
  anchor,
  onClose,
  children,
}: {
  anchor: Anchor;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const { width, height } = panel.getBoundingClientRect();
    const gap = 6;
    const below = anchor.top + anchor.height + gap;
    const fits = below + height <= window.innerHeight - gap;
    setPlace({
      left: Math.max(gap, Math.min(anchor.left, window.innerWidth - width - gap)),
      top: fits ? below : Math.max(gap, anchor.top - height - gap),
    });
  }, [anchor]);

  // Only once it's in place: focus doesn't land on something hidden.
  const placed = place !== null;
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => {
    const leave = () => close.current();
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) leave();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") leave();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", leave, true);
    window.addEventListener("resize", leave);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", leave, true);
      window.removeEventListener("resize", leave);
    };
  }, []);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps its clicks from the calendar behind.
    // biome-ignore lint/a11y/useKeyWithClickEvents: same.
    <div
      ref={ref}
      onClick={(event) => event.stopPropagation()}
      onMouseMove={(event) => event.stopPropagation()}
      className="fixed z-50 rounded-xl bg-white shadow-lg ring-1 ring-zinc-200"
      style={place ?? { left: 0, top: 0, visibility: "hidden" }}
    >
      {children}
    </div>
  );
}
