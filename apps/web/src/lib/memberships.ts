import type {
  MembershipCreateInput,
  MembershipPatchInput,
  MembershipRedeemInput,
  MembershipRenewInput,
} from "@openturnly/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Membership, type MembershipGrant, type MembershipRedemption } from "./api.ts";

function membershipKeys(businessId: string) {
  return {
    base: `/api/businesses/${businessId}/memberships`,
    list: ["businesses", businessId, "memberships"],
    sales: ["businesses", businessId, "sales"],
    cash: ["businesses", businessId, "cash"],
  } as const;
}

export function useMemberships(
  businessId: string,
  filter: { customerId?: string } = {},
  { enabled = true } = {},
) {
  const { base, list } = membershipKeys(businessId);
  const query = filter.customerId
    ? `?${new URLSearchParams({ customerId: filter.customerId })}`
    : "";
  return useQuery({
    queryKey: [...list, filter.customerId ?? "all"],
    enabled,
    queryFn: async () => (await api<{ memberships: Membership[] }>(`${base}${query}`)).memberships,
  });
}

export function useMembershipDetail(businessId: string, membershipId: string | null) {
  const { base, list } = membershipKeys(businessId);
  return useQuery({
    queryKey: [...list, "detail", membershipId],
    enabled: membershipId !== null,
    queryFn: async () =>
      api<{
        membership: Membership;
        grants: MembershipGrant[];
        redemptions: MembershipRedemption[];
      }>(`${base}/${membershipId}`),
  });
}

export function useMembershipMutations(businessId: string) {
  const { base, list, sales, cash } = membershipKeys(businessId);
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: list });
    void queryClient.invalidateQueries({ queryKey: sales });
    void queryClient.invalidateQueries({ queryKey: cash });
  };
  return {
    create: useMutation({
      mutationFn: (input: MembershipCreateInput) =>
        api<{ membership: Membership }>(base, { method: "POST", body: input }),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ id, ...body }: { id: string } & MembershipPatchInput) =>
        api<{ membership: Membership }>(`${base}/${id}`, { method: "PATCH", body }),
      onSuccess: invalidate,
    }),
    renew: useMutation({
      mutationFn: ({ id, ...body }: { id: string } & MembershipRenewInput) =>
        api<{ membership: Membership }>(`${base}/${id}/renew`, { method: "POST", body }),
      onSuccess: invalidate,
    }),
    redeem: useMutation({
      mutationFn: ({ id, ...body }: { id: string } & MembershipRedeemInput) =>
        api<{ membership: Membership; redemption: MembershipRedemption }>(`${base}/${id}/redeem`, {
          method: "POST",
          body,
        }),
      onSuccess: invalidate,
    }),
    voidRedemption: useMutation({
      mutationFn: ({ id, redemptionId }: { id: string; redemptionId: string }) =>
        api<{ membership: Membership }>(`${base}/${id}/redemptions/${redemptionId}/void`, {
          method: "POST",
          body: {},
        }),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(`${base}/${id}`, { method: "DELETE" }),
      onSuccess: invalidate,
    }),
  };
}
