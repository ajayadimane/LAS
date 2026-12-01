import type { PaymentMode, PriceInfo, Prices, Pricing } from "@/api/services";
import { readPaymentMode } from "@/lib/customerStatus";

/**
 * Helpers over the prices the middleware computes (app/services/pricing.py).
 * The UI never works out GST or discounts itself: each line comes priced
 * from the API, and a payment is the sum of its lines, exactly as the
 * backend charges it.
 */

export const ZERO_PRICE: PriceInfo = { fee: 0, discount: 0, taxable: 0, gst: 0, total: 0 };

export const addPrices = (a: PriceInfo, b: PriceInfo): PriceInfo => ({
  fee: a.fee + b.fee,
  discount: a.discount + b.discount,
  taxable: a.taxable + b.taxable,
  gst: a.gst + b.gst,
  total: a.total + b.total,
});

export const sumPrices = (prices: PriceInfo[]) => prices.reduce(addPrices, ZERO_PRICE);

export const priceFor = (prices: Prices, mode: PaymentMode) => prices[mode];

/** The mode a service was paid with (vendor value), defaulting to Pay later (full price). */
export const paidMode = (paymentMode: string | null): PaymentMode =>
  readPaymentMode(paymentMode) === "Pay now" ? "pay_now" : "pay_later";

/** "18% GST" */
export const gstText = (p: Pricing) => `${pct(p.gst_percent)}% ${p.gst_label}`;

/** "10%", or null when there is no Pay now discount. */
export const discountText = (p: Pricing) => (p.pay_now_discount_percent > 0 ? `${pct(p.pay_now_discount_percent)}%` : null);

const pct = (n: number) => String(Number(n.toFixed(2)));
