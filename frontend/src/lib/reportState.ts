import { useEffect, useState } from "react";
import type { ApiError } from "@/api/client";
import { useCatalog, type ReportSummary } from "@/api/services";
import { analysisFailed, underAdvisoryReview } from "@/api/reportLock";
import type { Tone } from "@/components/ui/StatusPill";
import { moneyToRupees, parseFinancialNumber } from "@/lib/format";

/**
 * What a report card should show, from the report-summary query. Shared by
 * the web ReportSummarySection and the mobile report view so both read the
 * 403 / 404 bodies the same way.
 */

export const READINESS_COPY: Record<ReportSummary["readiness_status"], { label: string; tone: Tone }> = {
  READY_FOR_SUBMISSION_REVIEW: { label: "Ready for submission review", tone: "success" },
  CORRECTIONS_REQUIRED: { label: "Corrections required", tone: "warning" },
  EXPERT_REVIEW_REQUIRED: { label: "Needs expert review", tone: "warning" },
  INSUFFICIENT_INFORMATION: { label: "Insufficient information", tone: "neutral" },
};

/** The 403 "not available yet" body: { detail: { detail, status, reasons, started_at } }. */
interface LockedBody {
  /** started_at: when the current analysis started, sent while QUEUED/RUNNING
   * and while an expert banker reviews the finished report. */
  detail?: { detail?: string; status?: string; reasons?: string[]; started_at?: string };
}

/** The reason the report endpoints give while a Pay later customer has not paid yet. */
export const CUSTOMER_PAYMENT_DUE = "CUSTOMER_PAYMENT_DUE";

/** The report is finished and locked only because the customer still owes the Pay later amount. */
export const isCustomerPaymentDue = (reasons: string[] | undefined) =>
  !!reasons?.includes(CUSTOMER_PAYMENT_DUE) && !reasons.includes("REPORT_NOT_COMPLETED");

export type ReportView =
  | { kind: "pending" }
  | { kind: "none" }
  | { kind: "payment_due" }
  | { kind: "failed" }
  /** stage "advisory": the analysis is done and an expert banker is reviewing it. */
  | { kind: "running"; startedAt: string; stage: "analysis" | "advisory" }
  | { kind: "locked"; status: string | null; reasons: string[] }
  | { kind: "error"; message: string }
  | { kind: "ready"; summary: ReportSummary }
  | { kind: "empty" };

/**
 * `withPaymentDue`: the caller has a payment-due panel to show; without one a
 * payment lock reads as an ordinary "not available yet".
 */
export function reportView(
  summary: ReportSummary | undefined, pending: boolean, error: ApiError | null, withPaymentDue = true,
): ReportView {
  const locked = (error?.body as LockedBody | undefined)?.detail;
  if (pending) return { kind: "pending" };
  if (error?.status === 404) return { kind: "none" };
  if (error?.status === 403 && withPaymentDue && isCustomerPaymentDue(locked?.reasons)) return { kind: "payment_due" };
  if (analysisFailed(error)) return { kind: "failed" };
  if (error?.status === 403 && locked?.started_at) return {
    kind: "running", startedAt: locked.started_at, stage: underAdvisoryReview(error) ? "advisory" : "analysis",
  };
  if (error?.status === 403) return { kind: "locked", status: locked?.status ?? null, reasons: locked?.reasons ?? [] };
  if (error) return { kind: "error", message: error.message };
  return summary ? { kind: "ready", summary } : { kind: "empty" };
}

/** The financial overview, in rupees (null = not in the DPR / not computable). */
export function financialFigures(summary: ReportSummary) {
  const fo = summary.financial_overview;
  return {
    projectCost: fo.project_cost_total ? moneyToRupees(fo.project_cost_total) : null,
    requestedLoan: fo.requested_loan ? moneyToRupees(fo.requested_loan) : null,
    promoterContribution: fo.promoter_contribution ? moneyToRupees(fo.promoter_contribution) : null,
    firstYearDscr: parseFinancialNumber(fo.first_year_dscr?.computed_value),
  };
}

/** Used until the catalog arrives, or from an older backend (DPR_REPORT_ETA_MINUTES). */
export const DEFAULT_REPORT_ETA_MINUTES = 30;

/** How long a DPR analysis usually takes, from the server's catalog. With
 * advisory review on, this includes the expert banker's review (hours). */
export const useReportEtaMinutes = (): number =>
  useCatalog().data?.report_eta_minutes ?? DEFAULT_REPORT_ETA_MINUTES;

/** "about 30 minutes", "about 48 hours", "about 4 days": whole hours and days,
 * rounded down, exactly as the backend's eta_text (app/services/eta.py). */
export const etaText = (minutes: number): string => {
  if (minutes < 120) return `about ${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours <= 72 ? `about ${hours} hours` : `about ${Math.floor(hours / 24)} days`;
};

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Counts down from when the analysis started (the report 403's `started_at`)
 * to the usual time it takes. null = unparseable start.
 */
export function useAnalysisCountdown(startedAt: string) {
  const minutes = useReportEtaMinutes();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return null;
  const total = minutes * 60_000;
  // A browser clock slightly ahead of the server never shows more than the full time.
  const left = Math.min(total, Math.max(0, start + total - now));
  const secs = Math.ceil(left / 1000);
  return {
    minutes,
    overdue: left === 0,
    percentDone: Math.round(((total - left) / total) * 100),
    secondsLeft: secs,
    mmss: `${pad(Math.floor(secs / 60))}:${pad(secs % 60)}`,
  };
}
