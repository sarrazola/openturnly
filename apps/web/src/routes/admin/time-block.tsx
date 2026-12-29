import { instantToZoned, parseTime, timeBlockSchema, todayIn } from "@openturnly/core";
import { Lock } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useConfirm } from "../../components/confirm.tsx";
import { Modal } from "../../components/controls.tsx";
import { RangeCalendar } from "../../components/range-calendar.tsx";
import { toast } from "../../components/toast.tsx";
import { Alert, Button, Field, Input, Select } from "../../components/ui.tsx";
import { TimeInput } from "../../components/weekly-hours.tsx";
import type { TimeBlock } from "../../lib/api.ts";
import { useProfessionals, useTimeBlockMutations } from "../../lib/catalog.ts";
import { formatDay } from "../../lib/format.ts";
import { errorMessage, type FieldErrors, fieldMessage, validate } from "../../lib/forms.ts";
import { useBusinessContext } from "./business.tsx";

/** "09:00" and 60 is "10:00"; never past the end of the day. */
function timeAfter(time: string, length: number) {
  const minutes = Math.min(parseTime(time) + length, 23 * 60 + 59);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * Takes part of a day off the agenda: a meeting, an errand. Admins block anyone's time or the
 * whole business's; professionals, their own.
 */
export function TimeBlockForm({
  resourceId: initialResourceId,
  date: initialDate,
  time: initialTime,
  onClose,
}: {
  /** The professional the agenda is showing, to start with them. */
  resourceId: string | null;
  /** The day and time clicked on the agenda, to start there. */
  date?: string;
  time?: string | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { business } = useBusinessContext();
  const { access } = business;
  const isProfessional = access.role === "professional";
  const team = useProfessionals(business.id).data ?? [];
  const { add } = useTimeBlockMutations(business.id);
  const today = todayIn(business.timezone);
  // An owner or admin who takes appointments most likely blocks their own time.
  const [resourceId, setResourceId] = useState(initialResourceId || access.resourceId || "");
  const [date, setDate] = useState(initialDate ?? today);
  const [start, setStart] = useState(initialTime ?? "09:00");
  const [end, setEnd] = useState(() => timeAfter(initialTime ?? "09:00", 60));
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});

  const changeStart = (next: string) => {
    // The end moves along, so the block keeps its length.
    const length = parseTime(end) - parseTime(start);
    setStart(next);
    setEnd(timeAfter(next, Math.max(length, 0)));
  };

  const save = () => {
    const result = validate(timeBlockSchema, {
      resourceId: resourceId || null,
      date,
      start,
      end,
      reason,
    });
    setErrors(result.errors ?? {});
    if (!result.data) return;
    add.mutate(result.data, {
      onSuccess: ({ appointments }) => {
        toast.success(
          appointments > 0
            ? t("agenda.block.createdOver", { count: appointments })
            : t("agenda.block.created"),
        );
        onClose();
      },
    });
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={t("agenda.block.title")}
      description={t("agenda.block.hint")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} loading={add.isPending}>
            {t("agenda.block.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {add.isError && <Alert>{errorMessage(t, add.error)}</Alert>}
        {!isProfessional && team.length > 0 && (
          <Field label={t("agenda.block.who")}>
            {(props) => (
              <Select
                {...props}
                value={resourceId}
                onChange={(event) => setResourceId(event.target.value)}
              >
                <option value="">{t("agenda.block.everyone")}</option>
                {team.map((professional) => (
                  <option key={professional.id} value={professional.id}>
                    {professional.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <div className="rounded-lg border border-zinc-200 p-3">
          <RangeCalendar
            value={{ start: date, end: date }}
            onChange={(value) => setDate(value.start)}
            min={today}
            locale={i18n.resolvedLanguage ?? "es"}
            labels={{ previous: t("agenda.previous"), next: t("agenda.next") }}
          />
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-zinc-800">{t("agenda.block.hours")}</p>
          <div className="flex items-center gap-1.5">
            <TimeInput value={start} label={t("agenda.block.from")} onChange={changeStart} />
            <span className="text-zinc-400">–</span>
            <TimeInput value={end} label={t("agenda.block.to")} onChange={setEnd} />
          </div>
          {errors.end && (
            <p className="mt-1.5 text-[13px] text-red-600">{fieldMessage(t, "end", errors.end)}</p>
          )}
        </div>
        <Field
          label={t("agenda.block.reason")}
          optional
          hint={t("agenda.block.reasonHint")}
          error={fieldMessage(t, "reason", errors.reason)}
        >
          {(props) => (
            <Input
              {...props}
              maxLength={120}
              placeholder={t("agenda.block.reasonPlaceholder")}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
      </div>
    </Modal>
  );
}

/** A block opened from the agenda: what it is, and taking it off. */
export function TimeBlockDetails({ block, onClose }: { block: TimeBlock; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { business } = useBusinessContext();
  const { access } = business;
  const { remove } = useTimeBlockMutations(business.id);
  const confirm = useConfirm();
  const start = instantToZoned(Date.parse(block.startsAt), business.timezone);
  const end = instantToZoned(Date.parse(block.endsAt), business.timezone);
  // A block for the whole business is its admins' to take off.
  const canRemove = access.role !== "professional" || block.resourceId === access.resourceId;

  const takeOff = async () => {
    const ok = await confirm({
      title: t("agenda.block.removeTitle"),
      description: t("agenda.block.removeBody"),
      confirmLabel: t("agenda.block.remove"),
      tone: "danger",
    });
    if (!ok) return;
    remove.mutate(block.id, {
      onSuccess: () => {
        toast.success(t("agenda.block.removed"));
        onClose();
      },
      onError: (error) => toast.error(errorMessage(t, error)),
    });
  };

  const rows = [
    {
      label: t("booking.date"),
      value: `${formatDay(start.date, i18n.resolvedLanguage ?? "es")}, ${start.time} – ${end.time}`,
    },
    {
      label: t("agenda.block.who"),
      value: block.resourceName ?? t("agenda.block.everyone"),
    },
  ];
  return (
    <Modal
      open
      onClose={onClose}
      title={block.reason ?? t("agenda.block.blocked")}
      footer={
        <>
          {canRemove && (
            <Button
              variant="secondary"
              className="text-red-600 hover:text-red-700"
              loading={remove.isPending}
              onClick={takeOff}
            >
              {t("agenda.block.remove")}
            </Button>
          )}
          <Button onClick={onClose}>{t("common.close")}</Button>
        </>
      }
    >
      <dl className="divide-y divide-zinc-100 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex justify-between gap-4 py-2.5">
            <dt className="text-zinc-500">{row.label}</dt>
            <dd className="text-right font-medium text-zinc-900 first-letter:uppercase">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 flex items-center gap-2 text-[13px] text-zinc-500">
        <Lock className="size-3.5 shrink-0" aria-hidden />
        {t("agenda.block.note")}
      </p>
    </Modal>
  );
}
