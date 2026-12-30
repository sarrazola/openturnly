import type { WhatsappProviderOverride } from "@openturnly/core";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "../../components/controls.tsx";
import { toast } from "../../components/toast.tsx";
import { Alert, Badge, Spinner } from "../../components/ui.tsx";
import { useBusinessWhatsapp, useBusinessWhatsappMutations } from "../../lib/channels.ts";
import { cn } from "../../lib/cn.ts";
import { errorMessage } from "../../lib/forms.ts";
import { useBusinessContext } from "./business.tsx";
import { KapsoSetupPanel } from "./kapso-panel.tsx";

const OVERRIDES: WhatsappProviderOverride[] = ["inherit", "meta", "kapso"];

/**
 * Settings → WhatsApp: lets each business follow the installation default or override to Meta
 * or Kapso (with optional business-isolated Kapso credentials and guided wizard).
 */
export function BusinessWhatsappTab() {
  const { t } = useTranslation();
  const { business } = useBusinessContext();
  const overview = useBusinessWhatsapp(business.id);
  const { setProvider } = useBusinessWhatsappMutations(business.id);

  if (overview.isPending) return <Spinner />;
  if (overview.isError) return <Alert>{errorMessage(t, overview.error)}</Alert>;

  const data = overview.data;
  const showKapso = data.provider === "kapso" || data.connection !== null;

  const choose = (provider: WhatsappProviderOverride) => {
    setProvider.mutate(
      { provider },
      {
        onSuccess: () => toast.success(t("common.saved")),
        onError: (error) => toast.error(errorMessage(t, error)),
      },
    );
  };

  return (
    <div className="space-y-5">
      <SettingsCard
        title={t("whatsapp.provider.businessTitle")}
        description={t("whatsapp.provider.businessHint")}
        action={
          <Badge tone="brand">{t(`whatsapp.provider.names.${data.effectiveProvider}`)}</Badge>
        }
      >
        <div className="grid gap-2 sm:grid-cols-3">
          {OVERRIDES.map((option) => (
            <button
              key={option}
              type="button"
              disabled={setProvider.isPending}
              aria-pressed={data.provider === option}
              onClick={() => choose(option)}
              className={cn(
                "rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40",
                data.provider === option
                  ? "border-brand-500 bg-brand-50/60 ring-1 ring-brand-500"
                  : "border-zinc-200 hover:border-zinc-300",
              )}
            >
              <span className="block text-sm font-medium text-zinc-900">
                {t(`whatsapp.provider.options.${option}`)}
              </span>
              <span className="mt-0.5 block text-[13px] text-zinc-500">
                {option === "inherit"
                  ? t("whatsapp.provider.inheritDetail", {
                      provider: t(`whatsapp.provider.names.${data.installDefault}`),
                    })
                  : t(`whatsapp.provider.optionHints.${option}`)}
              </span>
            </button>
          ))}
        </div>
        <p className="text-[13px] text-zinc-500">
          {data.effectiveProvider === "meta"
            ? data.installHasMeta
              ? t("whatsapp.provider.usingInstallMeta")
              : t("whatsapp.provider.missingInstallMeta")
            : data.connection?.status === "connected"
              ? t("whatsapp.provider.usingOwnKapso")
              : data.connection
                ? t("whatsapp.provider.ownKapsoIncomplete")
                : data.installHasKapso
                  ? t("whatsapp.provider.usingInstallKapso")
                  : t("whatsapp.provider.missingKapso")}
        </p>
      </SettingsCard>

      {showKapso && <KapsoSetupPanel businessId={business.id} />}
    </div>
  );
}
