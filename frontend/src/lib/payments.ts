import { useCatalog, type CustomerService, type CustomerServices } from "@/api/services";
import type { Tone } from "@/components/ui/StatusPill";
import { isGuaranteed, readPaymentStatus } from "@/lib/customerStatus";
import { paidMode } from "@/lib/pricing";

/**
 * Per-service payments, read the same way by the web PaymentsTable and the
 * mobile payment overview / billing: amount at the mode it was paid with,
 * state, and the joining fee (charged with the first payment; which payment
 * that was is not recorded, so it is its own line).
 */

export type Viewer = "customer" | "bd";

export const isPaid = (s: CustomerService) => !s.requested && readPaymentStatus(s.payment_status).bucket === "paid";
export const isPayLater = (s: CustomerService) => isGuaranteed(s.payment_mode);

export function paymentState(s: CustomerService, viewer: Viewer): { label: string; tone: Tone } {
  if (s.requested) {
    const bd = viewer === "bd" ? "your" : "BA";
    return isPayLater(s)
      ? { label: `Awaiting ${bd} guarantee`, tone: "warning" }
      : { label: `Awaiting ${bd} confirmation`, tone: "warning" };
  }
  const { label, tone } = readPaymentStatus(s.payment_status);
  return { label, tone };
}

/** What the service costs with GST, at the price of the mode it was (or will be) paid with. */
export const amountOf = (s: CustomerService) => s.prices[paidMode(s.payment_mode)].total;

/** The services with a payment (opted or requested), the joining fee if charged, and totals. */
export function usePayments(data: CustomerServices | undefined) {
  const catalog = useCatalog();
  const rows = data?.services.filter((s) => s.opted || s.requested) ?? [];
  // Which payment carried the joining fee is not recorded: all Pay now = the
  // Pay now price (differs only if the joining fee is discounted).
  const joiningMode = rows.filter(isPaid).every((s) => paidMode(s.payment_mode) === "pay_now") ? "pay_now" : "pay_later";
  const joiningFee = data && !data.first_payment ? (catalog.data?.joining_fee_prices[joiningMode].total ?? null) : null;
  return {
    rows,
    joiningFee,
    totalPaid: rows.filter(isPaid).reduce((sum, s) => sum + amountOf(s), 0) + (joiningFee ?? 0),
    payLater: rows.filter((s) => isPaid(s) && isPayLater(s)).length,
    awaiting: rows.filter((s) => !isPaid(s)).length,
  };
}


/** "txn / correlation" from a payment error body, for support; null when the vendor sent neither. */
export function paymentReference(body: unknown): string | null {
  const err = (body as { error?: { transaction_id?: string | null; correlation_id?: string | null } } | null)?.error;
  if (!err?.transaction_id && !err?.correlation_id) return null;
  return `${err.transaction_id ?? "–"} / ${err.correlation_id ?? "–"}`;
}
