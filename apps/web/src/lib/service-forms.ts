import type { FormAnswers, FormDefinition, FormTemplateInput, FormTiming } from "@openturnly/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type PublicBusiness } from "./api.ts";

export type FormTemplate = {
  id: string;
  name: string;
  timing: FormTiming;
  definition: FormDefinition;
  version: number;
  consentVersion: number;
  serviceIds: string[];
};

export type FormsOverview = { enabled: boolean; templates: FormTemplate[] };

export type FormResponseSummary = {
  id: string;
  templateName: string;
  createdAt: string;
  submittedAt: string | null;
  appointment: { code: string; status: string; startsAt: string; serviceName: string };
  customer: { firstName: string; lastName: string } | null;
};

export type FormResponse = FormResponseSummary & {
  definition: FormDefinition;
  answers: FormAnswers | null;
  consentVersion: number;
  consentAcceptedAt: string | null;
  /** For the private link, while the form is waiting. */
  token: string | null;
};

/** What the private link's page gets. */
export type PublicForm = {
  state: "open" | "submitted" | "closed";
  business: Pick<
    PublicBusiness,
    "name" | "locale" | "timezone" | "brandColor" | "pageTheme" | "logoUrl" | "coverUrl"
  >;
  visit: { startsAt: string; service: string };
  form: { name: string; definition: FormDefinition } | null;
};

const keys = (businessId: string) => ["businesses", businessId, "service-forms"] as const;
const base = (businessId: string) => `/api/businesses/${businessId}/service-forms`;

export function useServiceForms(businessId: string) {
  return useQuery({
    queryKey: keys(businessId),
    queryFn: () => api<FormsOverview>(base(businessId)),
  });
}

export function useServiceFormMutations(businessId: string) {
  const queryClient = useQueryClient();
  const onSuccess = (overview: FormsOverview) =>
    queryClient.setQueryData(keys(businessId), overview);
  return {
    enable: useMutation({
      mutationFn: (enabled: boolean) =>
        api<FormsOverview>(`${base(businessId)}/settings`, {
          method: "PATCH",
          body: { enabled },
        }),
      onSuccess,
    }),
    save: useMutation({
      mutationFn: ({ id, input }: { id: string | null; input: FormTemplateInput }) =>
        api<FormsOverview>(`${base(businessId)}/templates${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: input,
        }),
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: (id: string) =>
        api<FormsOverview>(`${base(businessId)}/templates/${id}`, { method: "DELETE" }),
      onSuccess,
    }),
  };
}

export function useFormResponses(businessId: string) {
  return useQuery({
    queryKey: [...keys(businessId), "responses"],
    queryFn: async () =>
      (await api<{ responses: FormResponseSummary[] }>(`${base(businessId)}/responses`)).responses,
  });
}

export function useFormResponse(businessId: string, id: string | null) {
  return useQuery({
    queryKey: [...keys(businessId), "responses", id],
    enabled: id !== null,
    queryFn: () => api<FormResponse>(`${base(businessId)}/responses/${id}`),
  });
}

/** The customer's private link for a form still to fill in. */
export const formLink = (token: string) => `${window.location.origin}/f/${token}`;
