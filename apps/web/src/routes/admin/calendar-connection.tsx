import { CalendarCheck, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { Checklist } from "../../components/checklist.tsx";
import { Modal, SettingsCard, Switch, Toggle } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import { Alert, Badge, Button, Select } from "../../components/ui.tsx";
import type { CalendarOverview } from "../../lib/api.ts";
import { connectGoogleCalendar, useCalendar, useCalendarMutations } from "../../lib/calendar.ts";
import { cn } from "../../lib/cn.ts";
import { errorMessage } from "../../lib/forms.ts";

type Place = CalendarOverview["businesses"][number];

/** What Google's consent screen sends people back with (`?calendar=`). */
const OUTCOMES = [
  "connected",
  "denied",
  "calendar_not_allowed",
  "expired",
  "signed_out",
  "failed",
] as const;

/**
 * "Google Calendar" on the account page: the person connects their own Google account and
 * their appointments show up there, in a calendar named after each business or in their main
 * one, whose busy hours then aren't offered. Hidden on installs without a Google client.
 */
export function CalendarConnectionCard() {
  const { t } = useTranslation();
  const calendar = useCalendar();
  const { setTarget, setProfile, disconnect } = useCalendarMutations();
  const [params, setParams] = useSearchParams();
  const [leaving, setLeaving] = useState(false);

  // Coming back from Google: say how it went, once.
  const outcome = params.get("calendar");
  useEffect(() => {
    if (!outcome) return;
    if (outcome === "connected") toast.success(t("calendarSync.outcomes.connected"));
    else {
      const known = OUTCOMES.find((item) => item === outcome) ?? "failed";
      toast.error(t(`calendarSync.outcomes.${known}`));
    }
    setParams(
      (current) => {
        current.delete("calendar");
        return current;
      },
      { replace: true },
    );
  }, [outcome, setParams, t]);

  const data = calendar.data;
  if (!data?.available) return null;
  const { connection } = data;
  // Where appointments go: for someone connected, what they granted then.
  const access = connection?.access ?? data.access;

  const save = (input: Parameters<typeof setTarget.mutate>[0]) =>
    setTarget.mutate(input, { onError: (error) => toast.error(errorMessage(t, error)) });

  return (
    <SettingsCard
      title={t("calendarSync.title")}
      description={t(`calendarSync.description.${access}`)}
      action={
        connection ? (
          <Badge tone={connection.status === "connected" ? "success" : "warning"}>
            {t(`calendarSync.status.${connection.status}`)}
          </Badge>
        ) : null
      }
      footerNote={
        connection?.email ? t("calendarSync.connectedAs", { email: connection.email }) : undefined
      }
      footer={
        connection ? (
          <Button variant="secondary" size="sm" onClick={() => setLeaving(true)}>
            {t("calendarSync.disconnect")}
          </Button>
        ) : undefined
      }
    >
      {!connection && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-zinc-200 p-4">
          <p className="max-w-md text-sm text-zinc-600">{t("calendarSync.pitch")}</p>
          <Button onClick={() => connectGoogleCalendar()}>
            <CalendarCheck className="size-4" aria-hidden />
            {t("calendarSync.connect")}
          </Button>
        </div>
      )}

      {connection?.status === "disconnected" && (
        <Alert>
          <span className="flex flex-wrap items-center justify-between gap-3">
            {t("calendarSync.reconnectHint")}
            <Button size="sm" onClick={() => connectGoogleCalendar()}>
              {t("calendarSync.reconnect")}
            </Button>
          </span>
        </Alert>
      )}

      {connection?.status === "connected" &&
        data.access === "primary" &&
        connection.access === "separate" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand-200 bg-brand-50/50 p-4">
            <p className="max-w-md text-sm text-zinc-700">{t("calendarSync.upgradeHint")}</p>
            <Button size="sm" onClick={() => connectGoogleCalendar()}>
              {t("calendarSync.upgrade")}
            </Button>
          </div>
        )}

      {connection && data.businesses.length > 0 && (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {data.businesses.map((place) => (
            <BusinessRow
              key={place.id}
              place={place}
              onChange={save}
              onProfile={(resourceId) =>
                setProfile.mutate(
                  { businessId: place.id, resourceId },
                  { onError: (error) => toast.error(errorMessage(t, error)) },
                )
              }
              busy={setTarget.isPending || setProfile.isPending}
              inMain={access === "primary"}
            />
          ))}
        </ul>
      )}

      <Modal
        open={leaving}
        onClose={() => setLeaving(false)}
        title={t("calendarSync.disconnectTitle")}
        description={t("calendarSync.disconnectHint")}
        footer={
          <>
            <Button
              variant="secondary"
              loading={disconnect.isPending && disconnect.variables?.keepCalendars === true}
              onClick={() =>
                disconnect.mutate(
                  { keepCalendars: true },
                  {
                    onSuccess: () => setLeaving(false),
                    onError: (error) => toast.error(errorMessage(t, error)),
                  },
                )
              }
            >
              {t(`calendarSync.keep.${access}`)}
            </Button>
            <Button
              variant="danger"
              loading={disconnect.isPending && disconnect.variables?.keepCalendars === false}
              onClick={() =>
                disconnect.mutate(
                  { keepCalendars: false },
                  {
                    onSuccess: () => setLeaving(false),
                    onError: (error) => toast.error(errorMessage(t, error)),
                  },
                )
              }
            >
              {t(`calendarSync.delete.${access}`)}
            </Button>
          </>
        }
      >
        <p className="text-sm text-zinc-600">{t(`calendarSync.disconnectBody.${access}`)}</p>
      </Modal>
    </SettingsCard>
  );
}

/**
 * One business: on or off and, for owners and admins, whether they take appointments there
 * and whose go to their calendar.
 */
function BusinessRow({
  place,
  onChange,
  onProfile,
  busy,
  inMain,
}: {
  place: Place;
  onChange: (input: {
    businessId: string;
    enabled: boolean;
    resourceIds?: string[] | null;
    blocksTimes?: boolean;
  }) => void;
  onProfile: (resourceId: string | null) => void;
  busy: boolean;
  /** Appointments go to the person's main calendar, not one apart. */
  inMain: boolean;
}) {
  const { t } = useTranslation();
  const chooses = place.role !== "professional" && place.professionals.length > 0;
  const profileId = useId();
  const everyone = place.professionals.map((member) => member.id);
  // Their own always go, so only the others can be ticked.
  const own = place.ownResourceId;
  const others = place.professionals.filter((member) => member.id !== own);
  const picked = (place.resourceIds ?? everyone).filter((id) => id !== own);
  // What's saved decides which option shows; opening the list to choose saves nothing yet.
  const [opened, setOpened] = useState(false);
  const saved = place.resourceIds === null ? "everyone" : own && !picked.length ? "mine" : "some";
  const option = opened ? "some" : saved;
  const save = (resourceIds: string[] | null) =>
    onChange({ businessId: place.id, enabled: true, resourceIds });
  // An inactive professional of theirs isn't listed: that link is changed in Professionals.
  const asksProfile = chooses && (own === null || everyone.includes(own));
  // Whose busy hours count: who takes appointments, or hosts a business without a team.
  const takesTime = own !== null || (place.role !== "professional" && everyone.length === 0);

  return (
    <li className="space-y-3 px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-zinc-800">{place.name}</p>
          <p className="text-[13px] text-zinc-500">
            {place.role === "professional"
              ? t("calendarSync.ownAppointments")
              : !place.enabled
                ? t("calendarSync.off")
                : place.resourceIds === null
                  ? t("calendarSync.everyone")
                  : own && picked.length === 0
                    ? t("calendarSync.ownAppointments")
                    : own
                      ? t("calendarSync.ownAndSome", { count: picked.length })
                      : t("calendarSync.some", { count: picked.length })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {place.failing > 0 && (
            <span className="inline-flex items-center gap-1 text-[13px] text-amber-700">
              <TriangleAlert className="size-3.5" aria-hidden />
              {t("calendarSync.failing", { count: place.failing })}
            </span>
          )}
          <Toggle
            checked={place.enabled}
            disabled={busy}
            label={t("calendarSync.toggle", { name: place.name })}
            onChange={(enabled) => onChange({ businessId: place.id, enabled })}
          />
        </div>
      </div>

      {asksProfile && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <label htmlFor={profileId} className="text-[13px] text-zinc-700">
            {t("calendarSync.profile")}
          </label>
          <Select
            id={profileId}
            className="w-full sm:w-64"
            value={own ?? ""}
            disabled={busy}
            onChange={(event) => onProfile(event.target.value || null)}
          >
            <option value="">{t("calendarSync.profileNone")}</option>
            {place.professionals
              .filter((member) => !member.taken)
              .map((member) => (
                <option key={member.id} value={member.id}>
                  {t("calendarSync.profileOption", { name: member.name })}
                </option>
              ))}
          </Select>
        </div>
      )}

      {place.enabled && chooses && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="text-[13px] text-zinc-700">{t("calendarSync.whose")}</p>
            <div className="inline-flex rounded-md bg-zinc-100 p-0.5">
              {(["mine", "everyone", "some"] as const)
                // Without a profile there's no "mine", and without colleagues no one to choose.
                .filter((value) => (value === "mine" ? own : value === "some" ? others.length : 1))
                .map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={option === value}
                    disabled={busy}
                    onClick={() => {
                      setOpened(value === "some");
                      if (value === "mine" && saved !== "mine") save([]);
                      if (value === "everyone" && saved !== "everyone") save(null);
                    }}
                    className={cn(
                      "h-7 rounded px-2.5 text-[13px] font-medium transition-colors",
                      option === value
                        ? "bg-white text-zinc-900 shadow-xs"
                        : "text-zinc-500 hover:text-zinc-900",
                    )}
                  >
                    {t(`calendarSync.options.${value}`)}
                  </button>
                ))}
            </div>
          </div>
          {option === "some" && others.length > 0 && (
            <div className="space-y-2">
              {own && <p className="text-[13px] text-zinc-500">{t("calendarSync.mineToo")}</p>}
              <Checklist
                label={t("calendarSync.professionals")}
                items={others.map((member) => ({ id: member.id, label: member.name }))}
                value={picked}
                onChange={(resourceIds) => {
                  // Unticking the last one keeps the list open.
                  setOpened(true);
                  save(resourceIds);
                }}
              />
            </div>
          )}
        </div>
      )}

      {place.enabled && inMain && takesTime && (
        <Switch
          checked={place.blocksTimes}
          onChange={(blocksTimes) => onChange({ businessId: place.id, enabled: true, blocksTimes })}
          label={t("calendarSync.blocksTimes")}
          description={t("calendarSync.blocksTimesHint")}
        />
      )}

      {place.enabled && place.role !== "professional" && (
        <Link
          to={`/admin/businesses/${place.id}/settings?tab=integrations`}
          className="inline-block text-[13px] font-medium text-brand-700 hover:underline"
        >
          {t("calendarSync.eventDetails")}
        </Link>
      )}
    </li>
  );
}
