import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./client";
import { pollWhileAnalysing } from "./reportLock";
import type { VendorAck } from "./bd";

/** Something a service asks for when chosen, e.g. DPR Analysis: bank name, project name. */
export interface ServiceDetailInfo {
  key: string;
  /** Short, for summaries ("Bank name"). */
  label: string;
  max_length: number;
  /** What the form asks. */
  question: string;
  /** An example inside the empty field. */
  placeholder: string;
  /** One line of help under the field. */
  hint: string;
}

/** A detail as stored for one customer; null = not given yet. */
export interface ServiceDetailValue {
  key: string;
  label: string;
  value: string | null;
}

/** Per chosen service code, its details by key. */
export type ServiceDetails = Record<string, Record<string, string>>;

/** One fee, priced (app/services/pricing.py). Whole rupees: fee - discount + gst = total. */
export interface PriceInfo {
  /** Before discount and tax. */
  fee: number;
  /** Pay now discount; 0 for Pay later. */
  discount: number;
  taxable: number;
  gst: number;
  /** What is charged. */
  total: number;
}

/** The same fee priced for each payment mode. */
export interface Prices {
  pay_now: PriceInfo;
  pay_later: PriceInfo;
}

/** The rates behind every PriceInfo (backend config: GST_PERCENT, PAY_NOW_DISCOUNT_PERCENT, ...). */
export interface Pricing {
  gst_percent: number;
  gst_label: string;
  pay_now_discount_percent: number;
  pay_now_discount_on_joining_fee: boolean;
}

/** Mirrors app/schemas/enrolment.py. */
export interface CatalogService {
  code: string;
  name: string;
  /** Before discount and GST. */
  fee: number;
  prices: Prices;
  description: string;
  /** Paid and documented on a partner portal, not here. */
  external: boolean;
  portal_url: string | null;
  /** Asked for when the service is chosen; sent with the payment or request. */
  details: ServiceDetailInfo[];
  /** Heading and one line of context above `details`. */
  details_title: string;
  details_intro: string;
  /** A follow-up to this service's ready report (DPR Reanalysis, DPR Correction):
   * offered under that report only, never in the normal service list. */
  parent: string | null;
  follow_up: "reanalysis" | "correction" | null;
}

/** What a document upload may be (backend DOCUMENT_MAX_BYTES / DOCUMENT_ALLOWED_TYPES). */
export interface UploadLimits {
  max_bytes: number;
  allowed_types: string[];
}

export interface Catalog {
  /** Before discount and GST. */
  joining_fee: number;
  joining_fee_prices: Prices;
  pricing: Pricing;
  /** Optional: an older backend does not send it (lib/uploads.ts has the default). */
  uploads?: UploadLimits;
  /** A DPR analysis usually takes this long (optional: an older backend does not send it). */
  report_eta_minutes?: number;
  services: CatalogService[];
}

export interface FileInfo {
  name: string;
  content_type: string;
  size_bytes: number;
}

/** One in-house service for one customer. Statuses are raw vendor values; null = not set. */
export interface CustomerService {
  code: string;
  name: string;
  /** Before discount and GST. */
  fee: number;
  prices: Prices;
  opted: boolean;
  /** The customer asked for it themselves; waiting for the BD to authorize or decline. */
  requested: boolean;
  /** Lifecycle: Awaiting BD, Opted, Docs uploaded, Approved, Rejected, Report ready. */
  status: string | null;
  payment_status: string | null;
  payment_mode: string | null;
  /** The pool transfer, for pay later. */
  transaction_id: string | null;
  document: FileInfo | null;
  /** Paid and not yet approved. */
  can_upload: boolean;
  /** What was given when it was chosen (e.g. bank and project). */
  details: ServiceDetailValue[];
  /** A follow-up to this service's ready report (DPR Reanalysis, DPR Correction):
   * offered under that report only, never in the normal service list. */
  parent: string | null;
  follow_up: "reanalysis" | "correction" | null;
  /** Its document is analysed into a report (DPR Analysis): upload it with
   * document-with-analysis so the analysis starts at once. */
  analysed?: boolean;
  /** Repeatable follow-ups: the latest order (round 1, 2, ...); null = never ordered. */
  round: number | null;
}

export interface CustomerServices {
  person_id: string;
  services: CustomerService[];
  /** Customer-level summary of the services. */
  payment_status: string | null;
  payment_mode: string | null;
  doc_status: string | null;
  /** Nothing paid yet: the next payment includes the joining fee. */
  first_payment: boolean;
  /** A pay-later transfer's outcome is unknown. No new payment until support reconciles it. */
  payment_in_progress: boolean;
}

/** How one fee is priced. */
export type PaymentMode = "pay_now" | "pay_later";

/**
 * How a payment is made: all now, all later, or (first payment only) the
 * joining fee now by QR and the services later from the pool.
 */
export type PaymentChoice = PaymentMode | "joining_now";

export interface PaymentInput {
  services: string[];
  mode: PaymentChoice;
  bd_consent?: boolean;
  customer_consent?: boolean;
  /** Required for every chosen service with details. */
  details?: ServiceDetails;
}

export interface PaymentResponse {
  person_id: string;
  mode: PaymentChoice;
  services: string[];
  /** Charged, GST included, less any Pay now discount. */
  amount: number;
  /** The part of amount that is the joining fee, with GST (first payment only). */
  joining_fee: number;
  breakdown: PriceInfo;
  /** Collected by QR now. */
  paid_now: number;
  /** Paid from the pool; the customer repays it later. */
  paid_later: number;
  payment_status: string;
  transfer: VendorAck | null;
  /** False: the money moved but the customer is not marked paid. Never pay again. */
  status_recorded: boolean;
}

export interface DocumentUploadResponse {
  person_id: string;
  code: string;
  document: FileInfo;
  doc_status: string;
}

/** Response from .../document-with-analysis: stores the document and queues
 * its DPR analysis in one call (app/services/dpr_agentic/document_queue.py). */
export interface DocumentWithAnalysisResponse {
  wallet_storage_status: "STORED" | "FAILED";
  wallet_error: string | null;
  analysis_status: "QUEUED" | "NOT_QUEUED" | "RATE_LIMITED" | "ALREADY_ANALYSED";
  report_status: "NOT_PUBLISHED";
  run_id: string | null;
}

/** Mirrors app/services/dpr_agentic/schemas.py's Finding. */
export interface AnalysisFinding {
  category: string;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  explanation: string;
  evidence_page: number | null;
  evidence_quote: string | null;
  verification: "source_verified" | "unverified" | "needs_clarification";
  suggested_action: string;
  provenance: "extracted" | "calculated" | "ai_interpreted" | "assumption" | "unverified";
}

/** Mirrors app/services/dpr_agentic/schemas.py's AnalysisResult. */
export interface AnalysisReport {
  service_request_id: string;
  wallet_document_id: string;
  document_sha256: string;
  status: "completed" | "incomplete";
  findings: AnalysisFinding[];
  unresolved_questions: string[];
  disclaimer: string;
}

/** Mirrors app/services/dpr_agentic/cam_snapshot.py's Money. */
export interface Money {
  amount: number | string;
  currency: string;
  unit: "absolute" | "lakh" | "crore";
}

/** Mirrors app/services/dpr_agentic/cam_snapshot.py's CalculationTrace. */
export interface CalculationTrace {
  formula: string;
  inputs: Record<string, string>;
  computed_value: number | string | null;
  status: "COMPUTED" | "NOT_COMPUTABLE";
  reason_not_computable: string | null;
  calculation_version: string;
}

export type ReadinessStatus =
  | "READY_FOR_SUBMISSION_REVIEW"
  | "CORRECTIONS_REQUIRED"
  | "EXPERT_REVIEW_REQUIRED"
  | "INSUFFICIENT_INFORMATION";

/** Section 17 dashboard status card -- mirrors report_http.resolve_summary(). */
export interface ReportSummary {
  version: number;
  /** The DPR does not name the customer; analysed at this person's request (src/lib/dprMismatch.ts). */
  name_override?: { by_role: "customer" | "bd"; at: string | null } | null;
  readiness_status: ReadinessStatus;
  must_fix_count: number;
  should_fix_count: number;
  good_to_fix_count: number;
  critical_findings_count: number;
  outstanding_clarifications_count: number;
  evidence_references_count: number;
  financial_overview: {
    project_cost_total: Money | null;
    requested_loan: Money | null;
    promoter_contribution: Money | null;
    funding_gap: CalculationTrace | null;
    /** DSCR of the first year that repays principal (not an average). */
    first_year_dscr: CalculationTrace | null;
  };
}

/** Mirrors report_http.resolve_annexures()'s dict shape: Section 12's
 * seven annexures (A-G), each with its own shape plus a `missing` list --
 * see app/services/dpr_agentic/cam_annexures.py. Left loose here since the
 * frontend only shows this as a read-only JSON panel today. */
export interface ReportAnnexureSection {
  missing: string[];
  [key: string]: unknown;
}

export interface ReportAnnexures {
  A_financial_statements: ReportAnnexureSection;
  B_repayment: ReportAnnexureSection;
  C_sensitivity_analysis: ReportAnnexureSection;
  D_project_feasibility: ReportAnnexureSection;
  E_findings_register: ReportAnnexureSection;
  F_sbi_and_scheme_references: ReportAnnexureSection;
  G_audit_trail: ReportAnnexureSection;
}

/** Pay later services a customer has not paid for yet. Their reports stay locked until the BD confirms. */
export interface DueItem {
  code: string;
  name: string;
  /** Whole rupees owed for this service. */
  amount: number;
}

export interface Dues {
  person_id: string;
  dues: DueItem[];
  total: number;
}

export interface ConfirmDuesResponse {
  person_id: string;
  /** Service codes now marked paid by the customer. */
  settled: string[];
}

/** The service catalogue and fees, from the middleware's config. */
export const useCatalog = () =>
  useQuery({
    queryKey: ["catalog"],
    queryFn: () => api.get<Catalog>("services"),
    staleTime: 10 * 60_000,
  });

const customerPath = (bdId: string, personId: string, rest: string) =>
  `bd/customers/${encodeURIComponent(personId)}/${rest}?broker_id=${encodeURIComponent(bdId)}`;

const servicesKey = (bdId: string, personId: string) => ["bd", bdId, "customers", personId, "services"];

/** A customer's opted services, payment and document state. */
export const useCustomerServices = (bdId: string, personId: string | null) =>
  useQuery({
    queryKey: servicesKey(bdId, personId ?? ""),
    queryFn: () => api.get<CustomerServices>(customerPath(bdId, personId!, "services")),
    enabled: personId !== null,
  });

/**
 * Opt in and pay. Never retried: Pay later moves money. A 502 with code
 * PAYMENT_OUTCOME_UNKNOWN means the transfer may have happened.
 */
export const usePayment = (bdId: string, personId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PaymentInput) => api.post<PaymentResponse>(customerPath(bdId, personId, "payment"), input),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: servicesKey(bdId, personId) });
      queryClient.invalidateQueries({ queryKey: ["bd", bdId, "customers"] });
    },
  });
};

export const isOutcomeUnknown = (e: unknown) => e instanceof ApiError && e.code === "PAYMENT_OUTCOME_UNKNOWN";

/** Where one service's document is served (for fetchFile). */
export const documentPath = (bdId: string, personId: string, code: string) =>
  customerPath(bdId, personId, `services/${encodeURIComponent(code)}/document`);

/** Where one service's DPR analysis report is served as a PDF (for fetchFile) --
 * the same already-gated report useServiceReport reads as JSON, pre-rendered
 * server-side (see app/services/dpr_agentic/report_store.py), never regenerated
 * on this request. */
export const reportPdfPath = (bdId: string, personId: string, code: string) =>
  `${customerPath(bdId, personId, `services/${encodeURIComponent(code)}/report`)}&format=pdf`;

/** Where one service's Annexure B figures are served (project cost, means
 * of finance, financial ratios, scenario analysis) -- the same gated
 * report as useServiceReport, reshaped, never a separate render. */
export const reportAnnexuresPath = (bdId: string, personId: string, code: string) =>
  customerPath(bdId, personId, `services/${encodeURIComponent(code)}/report/annexures`);

const reportKey = (bdId: string, personId: string, code: string) =>
  ["bd", bdId, "customers", personId, "services", code, "report"];

const reportSummaryKey = (bdId: string, personId: string, code: string) =>
  ["bd", bdId, "customers", personId, "services", code, "report-summary"];

/**
 * Uploads one service's document and queues its DPR analysis in the same
 * call (it replaces any earlier document). Analysis itself runs later,
 * out of band -- see useServiceReport for polling its result.
 * `acceptNameMismatch`: "yes, analyse it anyway" to a DPR that does not name
 * the customer (src/lib/dprMismatch.ts).
 */
export const useUploadDocument = (bdId: string, personId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ code, file, acceptNameMismatch }: { code: string; file: File; acceptNameMismatch?: boolean }) =>
      api.put<DocumentWithAnalysisResponse>(
        `${customerPath(bdId, personId, `services/${encodeURIComponent(code)}/document-with-analysis`)}` +
          `&filename=${encodeURIComponent(file.name)}` +
          (acceptNameMismatch ? "&accept_name_mismatch=true" : ""),
        file,
      ),
    onSuccess: (_res, { code }) => {
      queryClient.invalidateQueries({ queryKey: servicesKey(bdId, personId) });
      queryClient.invalidateQueries({ queryKey: ["bd", bdId, "customers"] });
      queryClient.invalidateQueries({ queryKey: reportKey(bdId, personId, code) });
    },
  });
};

/**
 * One service's DPR analysis report, once it is ready. A completed report
 * comes back as normal query data; "not available yet" (403, still running),
 * "never run" (404) and "feature off" (404 before any run exists) all come
 * back as an ApiError on query.error -- the component reads error.status.
 * Polls every 10s while the report might still be on its way.
 */
export const useServiceReport = (bdId: string, personId: string, code: string, enabled: boolean) =>
  useQuery<AnalysisReport, ApiError>({
    queryKey: reportKey(bdId, personId, code),
    queryFn: () => api.get<AnalysisReport>(customerPath(bdId, personId, `services/${encodeURIComponent(code)}/report`)),
    enabled,
    retry: false,
    refetchInterval: pollWhileAnalysing,
  });

/** Section 17 status card for one service's report: readiness, Must/Should/
 * Good counts, financial overview. Same gate and polling behaviour as
 * useServiceReport, served by the same backend call -- just a smaller body. */
export const useServiceReportSummary = (bdId: string, personId: string, code: string, enabled: boolean) =>
  useQuery<ReportSummary, ApiError>({
    queryKey: reportSummaryKey(bdId, personId, code),
    queryFn: () => api.get<ReportSummary>(customerPath(bdId, personId, `services/${encodeURIComponent(code)}/report/summary`)),
    enabled,
    retry: false,
    refetchInterval: pollWhileAnalysing,
  });

/** Annexure B figures, fetched only once the user opens that panel. */
export const useServiceReportAnnexures = (bdId: string, personId: string, code: string, enabled: boolean) =>
  useQuery<ReportAnnexures, ApiError>({
    queryKey: [...reportKey(bdId, personId, code), "annexures"],
    queryFn: () => api.get<ReportAnnexures>(reportAnnexuresPath(bdId, personId, code)),
    enabled,
    retry: false,
  });

/** BD: authorize a customer's own request. Pay later needs bd_consent (standing guarantor) and moves money. */
export const useAuthorize = (bdId: string, personId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ code, bdConsent }: { code: string; bdConsent: boolean }) =>
      api.post<PaymentResponse>(
        customerPath(bdId, personId, `services/${encodeURIComponent(code)}/authorize`),
        { bd_consent: bdConsent },
      ),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: servicesKey(bdId, personId) });
      queryClient.invalidateQueries({ queryKey: ["bd", bdId, "customers"] });
    },
  });
};

/** BD: decline a customer's own request. Nothing is charged. */
export const useDecline = (bdId: string, personId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) =>
      api.post<CustomerServices>(customerPath(bdId, personId, `services/${encodeURIComponent(code)}/decline`)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: servicesKey(bdId, personId) });
      queryClient.invalidateQueries({ queryKey: ["bd", bdId, "customers"] });
    },
  });
};


/** BD: what this customer still owes for Pay later services. */
export const useCustomerDues = (bdId: string, personId: string) =>
  useQuery({
    queryKey: [...servicesKey(bdId, personId), "dues"],
    queryFn: () => api.get<Dues>(customerPath(bdId, personId, "dues")),
  });

/**
 * BD: confirm the customer has paid what they owe (no money moves here; the
 * QR is a placeholder). Unlocks their reports for the customer and the BD.
 */
export const useConfirmCustomerPaid = (bdId: string, personId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (services?: string[]) =>
      api.post<ConfirmDuesResponse>(customerPath(bdId, personId, "dues/confirm"), { services: services ?? null }),
    onSettled: () => {
      // The report endpoints answer differently once unlocked.
      queryClient.invalidateQueries({ queryKey: servicesKey(bdId, personId) });
      // The list and this customer: their amount due (Payment pending) clears.
      queryClient.invalidateQueries({ queryKey: ["bd", bdId, "customers"] });
    },
  });
};

/** A service's key in /dues: `<code>#<round>` for a follow-up's round (each owed on its own). */
export const dueCode = (s: Pick<CustomerService, "code" | "round">) => (s.round ? `${s.code}#${s.round}` : s.code);

/** The customer's own services, without the report follow-ups. */
export const mainServices = <T extends { parent: string | null }>(services: T[]) => services.filter((s) => !s.parent);


// --- Advisory review: an expert banker's opinion on the report ------------------

export type AdvisoryAccuracy = "CORRECT" | "MOSTLY_CORRECT" | "PARTLY_CORRECT" | "INCORRECT";
export type AdvisoryLikelihood = "HIGH" | "MEDIUM" | "LOW" | "UNLIKELY";

/** The opinion as the customer and the BD see it (app/schemas/advisory.py
 * AdvisoryOpinionView). Released together with the report; 404 = none. */
export interface AdvisoryOpinion {
  reference: string;
  version: number;
  reviewed_at: string;
  reviewer: { label: string; former_bank: string | null; years_experience: number | null };
  accuracy: AdvisoryAccuracy;
  accuracy_label: string;
  finding_reviews: { finding_id: string; title: string; verdict: "AGREE" | "DISAGREE" | "UNSURE"; comment: string }[];
  missed_issues: string;
  likelihood_as_is: AdvisoryLikelihood;
  likelihood_after_fixes: AdvisoryLikelihood;
  sanctionable_amount_inr: number | null;
  key_risks: string;
  improvements: { area: "DPR" | "DOCUMENTS" | "FINANCIALS" | "ANALYSIS"; priority: "MUST" | "SHOULD"; text: string }[];
  suitable_banks: string[];
  best_bank: string;
  best_bank_reason: string;
  suitable_schemes: string[];
  banks_to_avoid: string;
  customer_note: string;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  has_pdf: boolean;
}

export const advisoryPdfPath = (bdId: string, personId: string, code: string) =>
  `${customerPath(bdId, personId, `services/${encodeURIComponent(code)}/advisory`)}&format=pdf`;

/** The expert banker's opinion on one customer's report. Fetch it only once
 * the report itself is released (same gate); a 404 means it has none. */
export const useServiceAdvisory = (bdId: string, personId: string, code: string, enabled: boolean) =>
  useQuery<AdvisoryOpinion, ApiError>({
    queryKey: [...reportKey(bdId, personId, code), "advisory"],
    queryFn: () => api.get<AdvisoryOpinion>(customerPath(bdId, personId, `services/${encodeURIComponent(code)}/advisory`)),
    enabled,
    retry: false,
  });
