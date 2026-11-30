import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { PaymentMode } from "@/api/services";

/**
 * DPR Reanalysis and DPR Correction: follow-ups to a ready DPR Analysis report
 * (app/services/sub_services.py). The same calls for the BD (on a customer's
 * behalf, `bd/customers/{id}/sub-services`) and the customer themselves
 * (`customer/sub-services`); `Scope` picks which.
 */

export type Scope = { viewer: "bd"; bdId: string; personId: string } | { viewer: "customer" };

export type OrderStatus = "AWAITING_BD" | "PROCESSING" | "PAID" | "ANALYSING" | "IN_PROGRESS" | "COMPLETED" | "DECLINED";

/** Mirrors app/schemas/sub_services.py. */
export interface SubServiceOrder {
  order_id: number;
  code: string;
  name: string;
  kind: "reanalysis" | "correction";
  status: OrderStatus;
  mode: PaymentMode;
  amount: number;
  transaction_id: string | null;
  requested_by: "BD" | "CUSTOMER";
  created_at: string;
  completed_at: string | null;
  file_name: string | null;
  /** Pay later, not paid by the customer yet: its result stays locked. */
  payment_due: boolean;
  can_upload: boolean;
  can_download: boolean;
  analysis_failed: boolean;
}

export interface SubServiceOffer {
  code: string;
  name: string;
  fee: number;
  description: string;
  kind: "reanalysis" | "correction";
  parent: string;
  open_order: SubServiceOrder | null;
}

export interface SubServices {
  person_id: string;
  available: boolean;
  reason: string | null;
  offers: SubServiceOffer[];
  orders: SubServiceOrder[];
}

export interface OrderInput {
  code: string;
  mode: PaymentMode;
  bd_consent?: boolean;
  customer_consent?: boolean;
}

/** `rest` under the scope's base; `query` is extra query string, without ? or &. */
const path = (scope: Scope, rest = "", query = "") => {
  if (scope.viewer === "customer") return `customer/sub-services${rest}${query ? `?${query}` : ""}`;
  const base = `bd/customers/${encodeURIComponent(scope.personId)}/sub-services${rest}?broker_id=${encodeURIComponent(scope.bdId)}`;
  return query ? `${base}&${query}` : base;
};

const key = (scope: Scope) =>
  scope.viewer === "customer" ? ["customer", "sub-services"] : ["bd", scope.bdId, "customers", scope.personId, "sub-services"];

/** Everything about the customer this scope's dashboard shows: services, dues, reports. */
const customerKey = (scope: Scope) =>
  scope.viewer === "customer" ? ["customer"] : ["bd", scope.bdId, "customers", scope.personId];

export const useSubServices = (scope: Scope, enabled = true) =>
  useQuery({
    queryKey: key(scope),
    queryFn: () => api.get<SubServices>(path(scope)),
    enabled,
    // While a reanalysis is running, its order turns COMPLETED on the server.
    refetchInterval: (q) => (q.state.data?.orders.some((o) => o.status === "ANALYSING") ? 10_000 : false),
  });

function useScopedMutation<I, O>(scope: Scope, fn: (input: I) => Promise<O>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: customerKey(scope) });
      if (scope.viewer === "bd") queryClient.invalidateQueries({ queryKey: ["bd", scope.bdId, "customers"] });
    },
  });
}

/**
 * The BD orders and pays, or the customer asks (it then waits for their BD).
 * Never retried: Pay later moves money (PAYMENT_OUTCOME_UNKNOWN = it may have).
 */
export const useOrderSubService = (scope: Scope) =>
  useScopedMutation(scope, (input: OrderInput) => api.post<{ order: SubServiceOrder }>(path(scope, "/orders"), input));

export const useAuthorizeSubService = (scope: Scope) =>
  useScopedMutation(scope, ({ orderId, bdConsent }: { orderId: number; bdConsent: boolean }) =>
    api.post<{ order: SubServiceOrder }>(path(scope, `/orders/${orderId}/authorize`), { bd_consent: bdConsent }),
  );

export const useDeclineSubService = (scope: Scope) =>
  useScopedMutation(scope, (orderId: number) => api.post<SubServiceOrder>(path(scope, `/orders/${orderId}/decline`)));

/** Reanalysis: the revised DPR; its analysis becomes the report's next version. */
export const useUploadRevisedDpr = (scope: Scope) =>
  useScopedMutation(scope, ({ orderId, file }: { orderId: number; file: File }) =>
    api.put<{ order: SubServiceOrder }>(path(scope, `/orders/${orderId}/document`, `filename=${encodeURIComponent(file.name)}`), file),
  );

/** Correction: where the corrected DPR is served (for DocumentPreview). */
export const correctedDprPath = (scope: Scope, orderId: number) => path(scope, `/orders/${orderId}/document`);
