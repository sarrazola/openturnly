import type {
  ColombianProvider,
  FactusPayAccountInput,
  PaymentConnectionInput,
  PaymentResolutionInput,
  WompiAccountInput,
} from "@openturnly/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type PaymentOverview } from "./api.ts";

const key = (businessId: string) => ["businesses", businessId, "payments"] as const;

export function usePayments(businessId: string) {
  return useQuery({
    queryKey: key(businessId),
    queryFn: () => api<PaymentOverview>(`/api/businesses/${businessId}/payments`),
  });
}

export function usePaymentMutations(businessId: string) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: key(businessId) });
  const base = `/api/businesses/${businessId}/payments`;
  return {
    connect: useMutation({
      mutationFn: (body: PaymentConnectionInput) =>
        api<PaymentOverview>(base, { method: "PUT", body }),
      onSuccess: refresh,
    }),
    disconnect: useMutation({
      mutationFn: () => api<PaymentOverview>(base, { method: "DELETE" }),
      onSuccess: refresh,
    }),
  };
}

/** Wompi and Factus Pay: each answer is the whole tab as it stands now. */
export function usePaymentAccountMutations(businessId: string) {
  const queryClient = useQueryClient();
  const base = `/api/businesses/${businessId}/payments`;
  const onSuccess = (overview: PaymentOverview) =>
    queryClient.setQueryData(key(businessId), overview);
  return {
    connectWompi: useMutation({
      mutationFn: (body: WompiAccountInput) =>
        api<PaymentOverview>(`${base}/accounts/wompi`, { method: "PUT", body }),
      onSuccess,
    }),
    connectFactusPay: useMutation({
      mutationFn: (body: FactusPayAccountInput) =>
        api<PaymentOverview>(`${base}/accounts/factus_pay`, { method: "PUT", body }),
      onSuccess,
    }),
    toggle: useMutation({
      mutationFn: ({ provider, enabled }: { provider: ColombianProvider; enabled: boolean }) =>
        api<PaymentOverview>(`${base}/accounts/${provider}`, {
          method: "PATCH",
          body: { enabled },
        }),
      onSuccess,
    }),
    disconnect: useMutation({
      mutationFn: (provider: ColombianProvider) =>
        api<PaymentOverview>(`${base}/accounts/${provider}`, { method: "DELETE" }),
      onSuccess,
    }),
    resolve: useMutation({
      mutationFn: ({ id, ...body }: PaymentResolutionInput & { id: string }) =>
        api<PaymentOverview>(`${base}/${id}/resolve`, { method: "POST", body }),
      onSuccess: (overview) => {
        onSuccess(overview);
        // Keeping the money makes a deposit of it.
        return queryClient.invalidateQueries({ queryKey: ["businesses", businessId, "deposits"] });
      },
    }),
  };
}
