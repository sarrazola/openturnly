import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { Avatar } from "../components/avatar.tsx";
import { BookingBackdrop } from "../components/booking-backdrop.tsx";
import { EMPTY_FORM_VALUE, type FormValue, ServiceForm } from "../components/service-form.tsx";
import { Alert, Spinner } from "../components/ui.tsx";
import { ApiError, api } from "../lib/api.ts";
import { brandStyle } from "../lib/brand.ts";
import type { PublicForm } from "../lib/service-forms.ts";
import { useTabBrand } from "../lib/tab-brand.ts";

/** A form's private link: /f/<token>. In the business's language and colour. */
export function FormPage() {
  const { token = "" } = useParams();
  const url = `/api/public/forms/${encodeURIComponent(token)}`;
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();
  const page = useQuery({
    queryKey: ["service-form", token],
    queryFn: () => api<PublicForm>(url),
    retry: false,
  });
  const locale = page.data?.business.locale ?? i18n.resolvedLanguage ?? "es";
  const t = i18n.getFixedT(locale);
  const [value, setValue] = useState<FormValue>(EMPTY_FORM_VALUE);
  const send = useMutation({
    mutationFn: () =>
      api<{ ok: true }>(url, {
        method: "POST",
        body: value,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["service-form", token] }),
  });

  useEffect(() => {
    // A link meant for one person: search engines leave it out, and it isn't passed on.
    const metas = [
      ["robots", "noindex"],
      ["referrer", "no-referrer"],
    ].map(([name, content]) => {
      const meta = document.createElement("meta");
      meta.name = name as string;
      meta.content = content as string;
      document.head.append(meta);
      return meta;
    });
    return () => {
      for (const meta of metas) meta.remove();
    };
  }, []);
  const shown = page.isSuccess ? page.data.business : undefined;
  useTabBrand(
    shown?.name ?? (page.isError ? t("serviceForms.public.notFound") : t("common.loading")),
    shown?.logoUrl,
  );

  if (page.isPending) return <Spinner className="min-h-screen" />;
  if (page.isError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 text-center">
        <h1 className="text-xl font-semibold">{t("serviceForms.public.notFound")}</h1>
      </div>
    );
  }
  const { business, visit, state, form } = page.data;
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: business.timezone,
  }).format(new Date(visit.startsAt));
  const failure = send.error instanceof ApiError ? send.error.code : null;
  return (
    <div
      className="relative isolate min-h-dvh px-3 py-8 sm:py-14"
      style={brandStyle(business.brandColor)}
    >
      <BookingBackdrop fixed theme={business.pageTheme} coverUrl={business.coverUrl} />
      <main className="mx-auto max-w-lg space-y-5 rounded-2xl bg-white p-5 shadow-lg ring-1 ring-zinc-950/5 sm:p-8">
        <header className="space-y-1">
          <div className="mb-4 flex items-center gap-3">
            <Avatar name={business.name} url={business.logoUrl} className="size-10 rounded-lg" />
            <p className="text-[15px] font-semibold text-zinc-900">{business.name}</p>
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900">
            {form?.name ?? t("serviceForms.public.title")}
          </h1>
          <p className="text-sm text-zinc-500">
            {visit.service} · {when}
          </p>
        </header>
        {failure && failure !== "form_submitted" && (
          <Alert>
            {t([`errors.${failure}`, "errors.unknown_error"] as unknown as "errors.unknown_error")}
          </Alert>
        )}
        {state === "submitted" && <Alert tone="success">{t("serviceForms.public.thanks")}</Alert>}
        {state === "closed" && <Alert tone="info">{t("serviceForms.public.closed")}</Alert>}
        {state === "open" && form && (
          <ServiceForm
            definition={form.definition}
            value={value}
            onChange={setValue}
            onComplete={() => send.mutate()}
            submitLabel={t("serviceForms.public.send")}
            loading={send.isPending}
            t={t}
          />
        )}
      </main>
    </div>
  );
}
