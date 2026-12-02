/**
 * How the vendor's per-customer status custom fields read on screen.
 *
 * Doc_Status, Payment_Status and Payment_Mode arrive as raw vendor strings;
 * "NA" (not set) arrives as null. The middleware writes "Paid" / "Processing",
 * "Pay now" / "Pay later" and "Uploaded" / "Partially uploaded" (config in
 * app/core/config.py); matching ignores case and spaces. An unrecognised value
 * is shown as-is (humanised) with a neutral pill and does not count towards
 * any filter, so nothing is silently misfiled.
 */

import type { Tone } from "@/components/ui/StatusPill";

export type DocBucket = "not-uploaded" | "awaiting" | "done" | "other";
export type PayBucket = "not-due" | "pending" | "paid" | "other";

interface Reading<B> {
  label: string;
  tone: Tone;
  bucket: B;
}

const DOC: Record<string, Reading<DocBucket>> = {
  PARTIALLY_UPLOADED: { label: "Partly uploaded", tone: "warning", bucket: "not-uploaded" },
  UPLOADED: { label: "Awaiting report", tone: "info", bucket: "awaiting" },
  AWAITING_REVIEW: { label: "Awaiting report", tone: "info", bucket: "awaiting" },
  APPROVED: { label: "Uploaded", tone: "success", bucket: "done" },
  AUTHORIZED: { label: "Uploaded", tone: "success", bucket: "done" },
};

const PAY: Record<string, Reading<PayBucket>> = {
  PENDING: { label: "Pending", tone: "warning", bucket: "pending" },
  PROCESSING: { label: "Processing", tone: "warning", bucket: "pending" },
  PAID: { label: "Paid", tone: "success", bucket: "paid" },
};

/** A customer's request to pay the joining fee now and the services later
 * (backend PAYMENT_MODE_JOINING_NOW, "Joining fee now"). */
export const JOINING_NOW_LABEL = "Joining fee now, services later";

const MODE: Record<string, string> = { PAY_NOW: "Pay now", PAY_LATER: "Pay later", JOINING_FEE_NOW: JOINING_NOW_LABEL };

/** Pay later, or the joining-fee-now split: the BA stands guarantor for the services. */
export const isGuaranteed = (raw: string | null) => {
  const m = raw === null ? null : readPaymentMode(raw);
  return m === "Pay later" || m === JOINING_NOW_LABEL;
};

/** "PAY_LATER" / "pay later" -> "Pay later" */
const humanise = (raw: string) => {
  const words = raw.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const key = (raw: string) => raw.trim().toUpperCase().replace(/[\s-]+/g, "_");

export function readDocStatus(raw: string | null): Reading<DocBucket> {
  // Amber, like the "Docs not uploaded" filter: the BA has something to do.
  if (raw === null) return { label: "Not uploaded", tone: "warning", bucket: "not-uploaded" };
  return DOC[key(raw)] ?? { label: humanise(raw), tone: "neutral", bucket: "other" };
}

export function readPaymentStatus(raw: string | null): Reading<PayBucket> {
  if (raw === null) return { label: "Not due", tone: "neutral", bucket: "not-due" };
  return PAY[key(raw)] ?? { label: humanise(raw), tone: "neutral", bucket: "other" };
}

export function readPaymentMode(raw: string | null): string | null {
  return raw === null ? null : (MODE[key(raw)] ?? humanise(raw));
}

/** A service's own lifecycle field (e.g. GeoCheck). */
const SERVICE: Record<string, { label: string; tone: Tone }> = {
  OPTED: { label: "Awaiting documents", tone: "warning" },
  DOCS_UPLOADED: { label: "Awaiting report", tone: "info" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected: upload again", tone: "warning" },
  REPORT_READY: { label: "Report ready", tone: "success" },
  // The vendor value stays "Awaiting BD" (stored on existing records); shown as BA.
  AWAITING_BD: { label: "Awaiting BA", tone: "warning" },
};

export function readServiceStatus(raw: string | null): { label: string; tone: Tone } {
  if (raw === null) return { label: "Not opted", tone: "neutral" };
  return SERVICE[key(raw)] ?? { label: humanise(raw), tone: "neutral" };
}

/**
 * The BD list's "Docs uploaded" column. Doc_Status only says whether the
 * documents are in; once a service's report is ready (its own field reads
 * "Report ready") that is what the BD wants to see instead.
 */
export function readDocsColumn(
  raw: string | null,
  services: { status?: string | null }[],
): Reading<DocBucket> {
  // Nothing opted yet: no document is expected, so not "not uploaded".
  if (services.length === 0) return { label: "No services yet", tone: "violet", bucket: "other" };
  const ready = services.filter((s) => s.status != null && key(s.status) === "REPORT_READY").length;
  if (ready > 0 && ready === services.length) return { label: "Report ready", tone: "success", bucket: "done" };
  if (ready > 0) return { label: `${ready} of ${services.length} reports ready`, tone: "info", bucket: "awaiting" };
  return readDocStatus(raw);
}

/**
 * A customer's payment as the BA's lists show it. A Pay later customer still
 * owing (amount_due > 0) is "Payment pending" in red, although Payment_Status
 * says Paid: the pool paid, the customer has not paid the BA back yet.
 */
export function readCustomerPayment(c: { payment_status: string | null; amount_due?: number }): Reading<PayBucket> & { due: number } {
  const due = c.amount_due ?? 0;
  if (due > 0) return { label: "Payment pending", tone: "danger", bucket: "pending", due };
  return { ...readPaymentStatus(c.payment_status), due: 0 };
}
