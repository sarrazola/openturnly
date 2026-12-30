import { useTranslation } from "react-i18next";
import { SettingsCard, Switch } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import { useUpdateBusiness } from "../../lib/businesses.ts";
import { errorMessage } from "../../lib/forms.ts";
import { useBusinessContext } from "./business.tsx";

export function OptionalModules() {
  const { business } = useBusinessContext();
  const { t } = useTranslation();
  const update = useUpdateBusiness(business.id);
  const modules = [
    ["menuEnabled", t("restaurant.title"), t("restaurant.moduleHint")],
    ["onlineTipsEnabled", t("onlineTips.title"), t("onlineTips.description")],
    ["waitingListEnabled", t("waiting.title"), t("waiting.description")],
    ["membershipsEnabled", t("memberships.title"), t("memberships.description")],
  ] as const;
  return (
    <SettingsCard title={t("waiting.modules")} description={t("waiting.modulesHint")}>
      {modules.map(([key, label, description]) => (
        <Switch
          key={key}
          label={label}
          description={description}
          checked={business[key]}
          disabled={update.isPending}
          onChange={(enabled) =>
            update.mutate(
              { [key]: enabled },
              {
                onSuccess: () => toast.success(t("common.saved")),
                onError: (error) => toast.error(errorMessage(t, error)),
              },
            )
          }
        />
      ))}
    </SettingsCard>
  );
}
