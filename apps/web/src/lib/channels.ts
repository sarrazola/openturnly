import type {
  BusinessWhatsappProviderInput,
  EmailConnectionInput,
  EmailTestInput,
  KapsoConnectionInput,
  KapsoCreateTemplatesInput,
  KapsoInstallProviderInput,
  KapsoSelectNumberInput,
  KapsoSetupLinkInput,
  SmsConnectionInput,
  SmsTestInput,
  WhatsappConnectionInput,
  WhatsappTestInput,
} from "@openturnly/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  type BusinessWhatsappOverview,
  type EmailOverview,
  type KapsoDiscoveredNumber,
  type KapsoOverview,
  type KapsoProviderOverview,
  type SmsOverview,
  type WhatsappOverview,
  type WhatsappTemplate,
} from "./api.ts";

const keys = {
  whatsapp: ["channels", "whatsapp"] as const,
  email: ["channels", "email"] as const,
  sms: ["channels", "sms"] as const,
};

type WhatsappTemplates = {
  source: "own" | "default" | null;
  templates: WhatsappTemplate[];
  error: string | null;
};

export function useWhatsapp() {
  return useQuery({
    queryKey: keys.whatsapp,
    queryFn: () => api<WhatsappOverview>("/api/channels/whatsapp"),
  });
}

export function useWhatsappTemplates() {
  return useQuery({
    queryKey: [...keys.whatsapp, "templates"],
    queryFn: () => api<WhatsappTemplates>("/api/channels/whatsapp/templates"),
  });
}

export function useWhatsappMutations() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.whatsapp });
  const base = "/api/channels/whatsapp";
  return {
    save: useMutation({
      mutationFn: (body: WhatsappConnectionInput) =>
        api<WhatsappOverview>(base, { method: "PUT", body }),
      onSuccess: refresh,
    }),
    connect: useMutation({
      mutationFn: () => api<WhatsappOverview>(`${base}/connect`, { method: "POST" }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: () => api<WhatsappOverview>(base, { method: "DELETE" }),
      onSuccess: refresh,
    }),
    prepareTemplates: useMutation({
      mutationFn: (body: KapsoCreateTemplatesInput) =>
        api<{ created: number; error: string | null }>(`${base}/templates`, {
          method: "POST",
          body,
        }),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: (body: WhatsappTestInput) =>
        api<{ ok: boolean; error: string | null }>(`${base}/test`, { method: "POST", body }),
    }),
  };
}

export function useEmail() {
  return useQuery({
    queryKey: keys.email,
    queryFn: () => api<EmailOverview>("/api/channels/email"),
  });
}

export function useEmailMutations() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.email });
  const base = "/api/channels/email";
  return {
    save: useMutation({
      mutationFn: (body: EmailConnectionInput) => api<EmailOverview>(base, { method: "PUT", body }),
      onSuccess: refresh,
    }),
    connect: useMutation({
      mutationFn: () => api<EmailOverview>(`${base}/connect`, { method: "POST" }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: () => api<EmailOverview>(base, { method: "DELETE" }),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: (body: EmailTestInput) =>
        api<{ ok: boolean; error: string | null }>(`${base}/test`, { method: "POST", body }),
    }),
  };
}

export function useSms() {
  return useQuery({
    queryKey: keys.sms,
    queryFn: () => api<SmsOverview>("/api/channels/sms"),
  });
}

export function useSmsMutations() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.sms });
  const base = "/api/channels/sms";
  return {
    save: useMutation({
      mutationFn: (body: SmsConnectionInput) => api<SmsOverview>(base, { method: "PUT", body }),
      onSuccess: refresh,
    }),
    connect: useMutation({
      mutationFn: () => api<SmsOverview>(`${base}/connect`, { method: "POST" }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: () => api<SmsOverview>(base, { method: "DELETE" }),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: (body: SmsTestInput) =>
        api<{ ok: boolean; error: string | null }>(`${base}/test`, { method: "POST", body }),
    }),
  };
}

type Source = "own" | "default" | null;

/** What a business's flows can send through, whoever set it up. */
export function useBusinessChannels(businessId: string) {
  return useQuery({
    queryKey: ["businesses", businessId, "channels"],
    queryFn: () =>
      api<{ whatsapp: Source; email: Source; sms: Source }>(
        `/api/businesses/${businessId}/channels`,
      ),
  });
}

export function useBusinessWhatsappTemplates(businessId: string) {
  return useQuery({
    queryKey: ["businesses", businessId, "channels", "whatsapp-templates"],
    queryFn: () =>
      api<WhatsappTemplates & { provider?: "meta" | "kapso" }>(
        `/api/businesses/${businessId}/channels/whatsapp-templates`,
      ),
  });
}

export function useWhatsappProvider() {
  return useQuery({
    queryKey: [...keys.whatsapp, "provider"],
    queryFn: () => api<KapsoProviderOverview>("/api/channels/whatsapp/provider"),
  });
}

export function useWhatsappProviderMutations() {
  const queryClient = useQueryClient();
  return {
    setDefault: useMutation({
      mutationFn: (body: KapsoInstallProviderInput) =>
        api<{ defaultProvider: "meta" | "kapso" }>("/api/channels/whatsapp/provider", {
          method: "PUT",
          body,
        }),
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: keys.whatsapp });
        queryClient.invalidateQueries({ queryKey: ["businesses"] });
      },
    }),
  };
}

export function useBusinessWhatsapp(businessId: string) {
  return useQuery({
    queryKey: ["businesses", businessId, "channels", "whatsapp"],
    queryFn: () => api<BusinessWhatsappOverview>(`/api/businesses/${businessId}/channels/whatsapp`),
  });
}

export function useBusinessWhatsappMutations(businessId: string) {
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["businesses", businessId, "channels"] });
  return {
    setProvider: useMutation({
      mutationFn: (body: BusinessWhatsappProviderInput) =>
        api<{
          provider: "inherit" | "meta" | "kapso";
          effectiveProvider: "meta" | "kapso";
          installDefault: "meta" | "kapso";
        }>(`/api/businesses/${businessId}/channels/whatsapp/provider`, {
          method: "PUT",
          body,
        }),
      onSuccess: refresh,
    }),
  };
}

const kapsoBase = (businessId?: string) =>
  businessId
    ? `/api/businesses/${businessId}/channels/whatsapp/kapso`
    : "/api/channels/whatsapp/kapso";

const kapsoKey = (businessId?: string) =>
  businessId
    ? (["businesses", businessId, "channels", "whatsapp", "kapso"] as const)
    : ([...keys.whatsapp, "kapso"] as const);

export function useKapso(businessId?: string) {
  return useQuery({
    queryKey: kapsoKey(businessId),
    queryFn: () => api<KapsoOverview>(kapsoBase(businessId)),
  });
}

export function useKapsoTemplates(businessId?: string, enabled = true) {
  return useQuery({
    queryKey: [...kapsoKey(businessId), "templates"],
    enabled,
    queryFn: () => api<WhatsappTemplates>(`${kapsoBase(businessId)}/templates`),
  });
}

export function useKapsoMutations(businessId?: string) {
  const queryClient = useQueryClient();
  const base = kapsoBase(businessId);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: kapsoKey(businessId) });
    queryClient.invalidateQueries({ queryKey: [...keys.whatsapp, "provider"] });
    if (businessId) {
      queryClient.invalidateQueries({ queryKey: ["businesses", businessId, "channels"] });
    }
  };
  return {
    save: useMutation({
      mutationFn: (body: KapsoConnectionInput) => api<KapsoOverview>(base, { method: "PUT", body }),
      onSuccess: refresh,
    }),
    createSetupLink: useMutation({
      mutationFn: (body: KapsoSetupLinkInput) =>
        api<{ setupLinkId: string; setupLinkUrl: string } & KapsoOverview>(`${base}/setup-link`, {
          method: "POST",
          body,
        }),
      onSuccess: refresh,
    }),
    discoverNumbers: useMutation({
      mutationFn: () =>
        api<{ ok: boolean; error: string | null; numbers: KapsoDiscoveredNumber[] }>(
          `${base}/numbers`,
        ),
    }),
    selectNumber: useMutation({
      mutationFn: (body: KapsoSelectNumberInput) =>
        api<KapsoOverview>(`${base}/select-number`, { method: "POST", body }),
      onSuccess: refresh,
    }),
    connect: useMutation({
      mutationFn: () => api<KapsoOverview>(`${base}/connect`, { method: "POST" }),
      onSuccess: refresh,
    }),
    registerWebhook: useMutation({
      mutationFn: () =>
        api<{ ok: boolean; webhookUrl: string } & KapsoOverview>(`${base}/webhook`, {
          method: "POST",
        }),
      onSuccess: refresh,
    }),
    prepareTemplates: useMutation({
      mutationFn: (body: KapsoCreateTemplatesInput = { includeAttendance: false }) =>
        api<{ created: number; error: string | null; templates: WhatsappTemplate[] }>(
          `${base}/templates`,
          { method: "POST", body },
        ),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: (body: WhatsappTestInput) =>
        api<{ ok: boolean; error: string | null; messageId: string | null }>(`${base}/test`, {
          method: "POST",
          body,
        }),
    }),
    remove: useMutation({
      mutationFn: () => api<KapsoOverview>(base, { method: "DELETE" }),
      onSuccess: refresh,
    }),
  };
}
