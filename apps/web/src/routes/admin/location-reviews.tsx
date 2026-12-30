import { googleReviewLink } from "@openturnly/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard, Switch } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import { Alert, Button, Field, Input, Select, Spinner, Textarea } from "../../components/ui.tsx";
import { api, type Location } from "../../lib/api.ts";
import { businessKeys, useLocations } from "../../lib/catalog.ts";
import { errorMessage } from "../../lib/forms.ts";
import type { SurveyResponse } from "../../lib/surveys.ts";
import { useBusinessContext } from "./business.tsx";

export function LocationReviews() {
  const { business } = useBusinessContext();
  const { t } = useTranslation();
  const locations = useLocations(business.id);
  if (locations.isPending) return <Spinner />;
  if (locations.isError) return <Alert>{errorMessage(t, locations.error)}</Alert>;
  return (
    <SettingsCard title={t("reviews.title")} description={t("reviews.description")}>
      {locations.data
        .filter((place) => place.active)
        .map((place) => (
          <LocationSettings key={place.id} place={place} />
        ))}
    </SettingsCard>
  );
}

function LocationSettings({ place }: { place: Location }) {
  const { business } = useBusinessContext();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(Boolean(place.googleReviewUrl));
  const [url, setUrl] = useState(place.googleReviewUrl ?? "");
  const [threshold, setThreshold] = useState(place.surveyAlertAt ?? 0);
  const { base, keys } = businessKeys(business.id);
  const invalid = enabled && !googleReviewLink.safeParse(url).success;
  const googleReviewUrl = enabled ? url.trim() : null;
  const dirty =
    googleReviewUrl !== (place.googleReviewUrl ?? null) || threshold !== (place.surveyAlertAt ?? 0);
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/surveys/locations/${place.id}`, {
        method: "PATCH",
        body: { googleReviewUrl, surveyAlertAt: threshold || null },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.locations });
      toast.success(t("common.saved"));
    },
    onError: (error) => toast.error(errorMessage(t, error)),
  });
  return (
    <fieldset
      className="space-y-3 border-t border-zinc-100 pt-3 first:border-0"
      disabled={save.isPending}
    >
      <legend className="pr-2 text-sm font-semibold text-zinc-900">{place.name}</legend>
      <Switch label={t("reviews.enabled")} checked={enabled} onChange={setEnabled} />
      {enabled && (
        <Field
          label={t("reviews.url")}
          hint={t("reviews.hint")}
          error={invalid && url ? t("reviews.invalid") : undefined}
        >
          {(props) => (
            <Input
              {...props}
              type="url"
              value={url}
              maxLength={512}
              placeholder="https://g.page/r/…/review"
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>
      )}
      <Field label={t("reviews.alert")} hint={t("reviews.alertHint")}>
        {(props) => (
          <Select
            {...props}
            className="max-w-60"
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          >
            <option value={0}>{t("reviews.off")}</option>
            {[1, 2, 3, 4, 5].map((star) => (
              <option key={star} value={star}>
                {t("reviews.threshold", { stars: star })}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {dirty && (
        <Button disabled={invalid} loading={save.isPending} onClick={() => save.mutate()}>
          {t("common.save")}
        </Button>
      )}
    </fieldset>
  );
}

export function FollowUp({ response }: { response: SurveyResponse }) {
  const { business } = useBusinessContext();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [resolution, setResolution] = useState("");
  const resolve = useMutation({
    mutationFn: () =>
      api(`/api/businesses/${business.id}/surveys/${response.id}/resolve`, {
        method: "PATCH",
        body: { resolution },
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["businesses", business.id, "surveys", "results"],
      }),
    onError: (error) => toast.error(errorMessage(t, error)),
  });
  if (!response.followUp) return null;
  if (response.followUp.resolvedAt)
    return (
      <p className="mt-2 text-sm whitespace-pre-wrap text-emerald-800">
        <strong>{t("reviews.resolved")}</strong> · {response.followUp.resolution}
      </p>
    );
  return (
    <details className="mt-3 rounded-lg bg-amber-50 p-3 text-sm">
      <summary className="cursor-pointer font-medium text-amber-900">
        {t("reviews.pending")}
      </summary>
      <div className="mt-3 space-y-2">
        <Field label={t("reviews.resolution")}>
          {(props) => (
            <Textarea
              {...props}
              rows={2}
              maxLength={500}
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
            />
          )}
        </Field>
        <Button
          size="sm"
          loading={resolve.isPending}
          disabled={!resolution.trim()}
          onClick={() => resolve.mutate()}
        >
          {t("reviews.resolve")}
        </Button>
      </div>
    </details>
  );
}
