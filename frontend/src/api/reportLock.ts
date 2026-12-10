import { ApiError } from "./client";

/** Why the report endpoints refuse (their 403 body: { detail: { detail, status, reasons } }). */
const reasonsOf = (error: unknown): string[] =>
  error instanceof ApiError && error.status === 403
    ? ((error.body as { detail?: { reasons?: string[] } } | undefined)?.detail?.reasons ?? [])
    : [];

/** The run behind the report failed (403 with status FAILED). Nothing will
 * change until the document is uploaded again, so stop polling and say so. */
export const analysisFailed = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 403 &&
  (error.body as { detail?: { status?: string } } | undefined)?.detail?.status?.toUpperCase() === "FAILED";

/**
 * The analysis is finished and only the customer's Pay later payment is
 * missing. Nothing changes until the BD confirms it, so there is nothing to
 * poll for: each poll would be a 403 plus a vendor call for no reason.
 */
export const lockedOnlyForPayment = (error: unknown): boolean => {
  const reasons = reasonsOf(error);
  return reasons.includes("CUSTOMER_PAYMENT_DUE") && !reasons.includes("REPORT_NOT_COMPLETED");
};

/**
 * The analysis is done and an expert banker is reviewing it (advisory review):
 * the report and the banker's opinion are released together, usually within
 * the catalog's report_eta_minutes. Takes hours, so poll slowly.
 */
export const underAdvisoryReview = (error: unknown): boolean => {
  const reasons = reasonsOf(error);
  return reasons.includes("ADVISORY_REVIEW_PENDING") && !reasons.includes("REPORT_NOT_COMPLETED");
};

/**
 * `refetchInterval` for the report endpoints: poll every 10 s while the
 * analysis is still running (a 403), every 60 s while an expert banker
 * reviews it, but never once the report is ready and locked only for payment
 * (see lockedOnlyForPayment), nor once it has failed.
 */
export const pollWhileAnalysing = (query: { state: { data: unknown; error: unknown } }): number | false =>
  query.state.data || !(query.state.error instanceof ApiError) || query.state.error.status !== 403
    ? false
    : lockedOnlyForPayment(query.state.error) || analysisFailed(query.state.error)
      ? false
      : underAdvisoryReview(query.state.error)
        ? 60_000
        : 10_000;
