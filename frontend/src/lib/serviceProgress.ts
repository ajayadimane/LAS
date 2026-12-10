import type { CustomerService, DocumentWithAnalysisResponse } from "@/api/services";
import type { Tone } from "@/components/ui/StatusPill";
import { isGuaranteed } from "@/lib/customerStatus";
import { etaText } from "@/lib/reportState";

/**
 * Where one service stands, read the same way by the web and mobile screens:
 * the five-step tracker, status and next-step wording, upload state, and the
 * follow-up (reanalysis / correction) stage.
 */

export const SERVICE_STEPS = ["Opted", "Upload", "Approval", "Analysis", "Report"] as const;

export const statusKey = (raw: string | null) => (raw ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
export const isPayLater = (s: CustomerService) => isGuaranteed(s.payment_mode);
export const isRejected = (s: CustomerService) => statusKey(s.status) === "REJECTED";

/** How many of SERVICE_STEPS are done (0 = still waiting on the BA). */
export function serviceProgress(s: CustomerService): number {
  if (s.requested) return 0;
  switch (statusKey(s.status)) {
    case "OPTED": return 1;
    case "REJECTED": return 1;
    case "DOCS_UPLOADED": return 2;
    case "APPROVED": return 3;
    case "REPORT_READY": return 5;
    default: return 1;
  }
}

/** The customer's view of a service's status. */
export function serviceStatus(s: CustomerService): { label: string; tone: Tone } {
  if (s.requested) {
    return isPayLater(s)
      ? { label: "Waiting for BA guarantee", tone: "warning" }
      : { label: "Waiting for BA to confirm payment", tone: "warning" };
  }
  switch (statusKey(s.status)) {
    case "OPTED": return { label: "Upload documents", tone: "neutral" };
    case "DOCS_UPLOADED": return { label: "Awaiting report", tone: "info" };
    case "APPROVED": return { label: "Analysis in progress", tone: "info" };
    case "REJECTED": return { label: "Documents rejected: upload again", tone: "warning" };
    case "REPORT_READY": return { label: "Report ready", tone: "success" };
    default: return { label: s.status ?? "Not started", tone: "neutral" };
  }
}

/** The line under the service name: how it is being paid. */
export function payLabel(s: CustomerService) {
  if (s.requested) return isPayLater(s) ? "Pay later" : "Pay now";
  if (statusKey(s.payment_status) === "PROCESSING") return "Payment processing";
  return isPayLater(s) ? "Pay later" : "Paid";
}

/** The customer can upload this service's document right now. */
export const canUploadNow = (s: CustomerService) => s.can_upload && !s.parent && (!s.document || isRejected(s));

export type NextStepIcon = "clock" | "alert" | "upload" | "chartsearch" | "checkcircle" | "info";

/** What the customer should do next, as one sentence. */
export function nextStep(s: CustomerService): { text: string; icon: NextStepIcon; tone: Tone } {
  if (s.requested) {
    return isPayLater(s)
      ? { text: "Your BA has been asked to stand guarantor. Uploads open once they confirm.", icon: "clock", tone: "warning" }
      : { text: "Your BA is confirming your payment. Uploads open once they do.", icon: "clock", tone: "warning" };
  }
  if (isRejected(s)) return { text: "Your document was rejected. Please upload a corrected one.", icon: "alert", tone: "warning" };
  switch (statusKey(s.status)) {
    case "OPTED": return { text: "Upload your document to start the service.", icon: "upload", tone: "info" };
    case "DOCS_UPLOADED": return { text: "Your document is with our team. We'll let you know when the report is ready.", icon: "clock", tone: "info" };
    case "APPROVED": return { text: "Your document is approved and the analysis is under way.", icon: "chartsearch", tone: "info" };
    case "REPORT_READY": return { text: "Your report is ready to view and download.", icon: "checkcircle", tone: "success" };
    default: return { text: "We'll update this as your service moves along.", icon: "info", tone: "neutral" };
  }
}

/* ---- The BD's side of a service's document ---- */

/** One upload per service: once a document is in, it can only be re-uploaded if it was rejected. */
export const canUploadDocument = (service: CustomerService) =>
  service.can_upload && (!service.document || isRejected(service));

export type UploadState = "needed" | "rejected" | "review" | "done" | "closed";

/** Where a service's document stands, from the BD's point of view: what, if anything, they must do. */
export function uploadState(s: CustomerService): UploadState {
  if (isRejected(s) && s.can_upload) return "rejected";
  if (!s.document) return s.can_upload ? "needed" : "closed";
  return s.can_upload ? "review" : "done";
}

export const UPLOAD_STATE_LABEL: Record<UploadState, { label: string; tone: Tone }> = {
  needed: { label: "Document needed", tone: "warning" },
  rejected: { label: "Rejected: re-upload", tone: "danger" },
  review: { label: "Uploaded · in review", tone: "info" },
  done: { label: "Complete", tone: "success" },
  closed: { label: "Uploads closed", tone: "neutral" },
};

/**
 * What to tell the customer after uploading their own document (analysed or
 * not). `ok: false` = show it as a warning, not a success.
 */
export function customerUploadMessage(
  fileName: string, res: DocumentWithAnalysisResponse | null, etaMinutes: number,
): { ok: boolean; text: string } {
  if (!res) return { ok: true, text: `${fileName} uploaded: sent for review` };
  if (res.wallet_storage_status === "FAILED") return { ok: false, text: `${fileName} could not be saved. Please try again.` };
  if (res.analysis_status === "QUEUED") {
    return { ok: true, text: `${fileName} uploaded: analysis started. Your report will be ready in ${etaText(etaMinutes)}.` };
  }
  if (res.analysis_status === "RATE_LIMITED") {
    return { ok: false, text: `${fileName} uploaded. Today's analysis limit is reached; please try again tomorrow.` };
  }
  return { ok: false, text: `${fileName} uploaded. Analysis could not start: please tell your BA.` };
}

/** What to tell the BD after uploading a customer's document. */
export const bdUploadMessage = (service: CustomerService, res: DocumentWithAnalysisResponse, etaMinutes: number) =>
  service.analysed && res.analysis_status === "QUEUED"
    ? `${service.name}: document uploaded, analysis started. The report will be ready in ${etaText(etaMinutes)}.`
    : `${service.name}: document uploaded`;

/* ---- Follow-ups (DPR reanalysis / correction) ---- */

const is = (value: string | null | undefined, expected: string) => (value ?? "").trim().toLowerCase() === expected.toLowerCase();

/** Where a follow-up's latest round stands. */
export type FollowUpStage = "none" | "requested" | "processing" | "awaiting-dpr" | "analysing" | "correcting" | "done";

export function followUpStage(s: CustomerService): FollowUpStage {
  if (s.requested) return "requested";
  if (!s.opted) return "none";
  if (is(s.payment_status, "Processing")) return "processing";
  if (is(s.status, "Report ready") || is(s.status, "Delivered")) return "done";
  if (s.follow_up === "correction") return "correcting";
  return is(s.status, "Docs uploaded") ? "analysing" : "awaiting-dpr";
}
