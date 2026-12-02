import { useEffect, useState, type ReactNode } from "react";
import { downloadMyDocument, useMyDues, useUploadMyDocument, useUploadMyDocumentForAnalysis } from "@/api/customer";
import { dueCode, type CustomerService, type Pricing } from "@/api/services";
import { useReportEtaMinutes } from "@/components/AnalysisCountdown";
import { CustomerAnalysisReport } from "@/components/CustomerAnalysisReport";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { StatusPill, type Tone } from "@/components/ui/StatusPill";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { isGuaranteed, readPaymentMode } from "@/lib/customerStatus";
import { inr } from "@/lib/format";
import { gstText, paidMode } from "@/lib/pricing";
import { serviceIcon } from "@/lib/serviceIcons";
import { DPR_CHECKING, acceptAttr, fileProblem, formatsLabel, sizeLabel, useUploadLimits } from "@/lib/uploads";

/**
 * Everything about one of the customer's own services in one place: what was
 * opted, the document, the payment and the report. Opens as a side sheet from
 * "My services" or an opted card in "Our Services".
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

/** Upload and view of one service's document, shared by the table row and the details sheet. */
export function useServiceDocument(s: CustomerService) {
  const toast = useToast();
  const plain = useUploadMyDocument();
  // A DPR is stored and its analysis queued in one call, as on the BA dashboard.
  const analysed = useUploadMyDocumentForAnalysis();
  const upload = s.analysed ? analysed : plain;
  const [opening, setOpening] = useState(false);
  const limits = useUploadLimits();
  const etaMinutes = useReportEtaMinutes();
  const onFile = (file: File | undefined) => {
    if (!file) return;
    const problem = fileProblem(file, limits);
    if (problem) {
      toast(problem, "default");
      return;
    }
    if (!s.analysed) {
      plain.mutate({ code: s.code, file }, { onSuccess: () => toast(`${file.name} uploaded: sent for review`, "success") });
      return;
    }
    analysed.mutate({ code: s.code, file }, {
      onSuccess: (res) => {
        if (res.wallet_storage_status === "FAILED") {
          toast(`${file.name} could not be saved. Please try again.`, "default");
        } else if (res.analysis_status === "QUEUED") {
          toast(`${file.name} uploaded: analysis started. Your report will be ready in about ${etaMinutes} minutes.`, "success");
        } else if (res.analysis_status === "RATE_LIMITED") {
          toast(`${file.name} uploaded. Today's analysis limit is reached; please try again tomorrow.`, "default");
        } else {
          toast(`${file.name} uploaded. Analysis could not start: please tell your BA.`, "default");
        }
      },
    });
  };
  const view = async () => {
    setOpening(true);
    try {
      await downloadMyDocument(s.code);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not open the document", "default");
    } finally {
      setOpening(false);
    }
  };
  return { upload, onFile, opening, view };
}

export function UploadButton({ service, className, label = "Upload" }: { service: CustomerService; className?: string; label?: string }) {
  const { upload, onFile } = useServiceDocument(service);
  const limits = useUploadLimits();
  return (
    <span className="inline-flex flex-col gap-1">
      <label className={cn("inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90",
        upload.isPending && "pointer-events-none opacity-60", className)}>
        <Icon name="upload" /> {upload.isPending ? (service.analysed ? DPR_CHECKING : "Uploading…") : label}
        <input type="file" accept={acceptAttr(limits.allowed_types)} className="sr-only" disabled={upload.isPending}
          onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {upload.isError && <span className="text-xs text-destructive">{upload.error.message}</span>}
    </span>
  );
}

/** The five-step tracker; `compact` is the slim bar used in tables and cards. */
export function ServiceStepper({ service, compact }: { service: CustomerService; compact?: boolean }) {
  const done = serviceProgress(service);
  const rejected = isRejected(service);
  if (compact) {
    return (
      <div className="flex gap-1.5" aria-label={`${done} of ${SERVICE_STEPS.length} steps done`}>
        {SERVICE_STEPS.map((step, i) => (
          <div key={step} className="w-11">
            <div className={cn("h-1.5 rounded-full", i < done ? "bg-primary" : i === done ? "bg-primary/30" : "bg-border")} />
            <p className={cn("mt-1.5 text-[10px]", i < done ? "font-semibold text-foreground" : "text-muted-foreground")}>{step}</p>
          </div>
        ))}
      </div>
    );
  }
  return (
    <ol className="flex items-start">
      {SERVICE_STEPS.map((step, i) => {
        const state = i < done ? "done" : i === done ? (rejected && i === 1 ? "problem" : "current") : "todo";
        return (
          <li key={step} className="relative flex flex-1 flex-col items-center text-center">
            {i > 0 && (
              <span aria-hidden="true" className={cn("absolute right-1/2 top-3.5 h-0.5 w-full -translate-y-1/2", i <= done ? "bg-primary" : "bg-border")} />
            )}
            <span className={cn("relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 text-[11px] font-bold",
              state === "done" && "border-primary bg-primary text-primary-foreground",
              state === "current" && "border-primary bg-card text-primary ring-4 ring-primary/15",
              state === "problem" && "border-warning-foreground bg-warning text-warning-foreground",
              state === "todo" && "border-border bg-card text-muted-foreground")}>
              {state === "done" ? <Icon name="check" className="h-3.5 w-3.5" /> : state === "problem" ? "!" : i + 1}
            </span>
            <span className={cn("mt-1.5 text-[11px]", state === "todo" ? "text-muted-foreground" : "font-semibold")}>{step}</span>
          </li>
        );
      })}
    </ol>
  );
}

export type DetailTab = "overview" | "documents" | "payment" | "report";
type Tab = DetailTab;

const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "overview", label: "Overview", icon: "grid" },
  { id: "documents", label: "Documents", icon: "file" },
  { id: "payment", label: "Payment", icon: "rupee" },
  { id: "report", label: "Report", icon: "report" },
];

/** What the customer should do next, as one sentence. */
function nextStep(s: CustomerService): { text: string; icon: IconName; tone: Tone } {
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

const toneBox: Record<Tone, string> = {
  success: "border-success-foreground/20 bg-success/60 text-success-foreground",
  warning: "border-warning-foreground/20 bg-warning/60 text-warning-foreground",
  info: "border-info-foreground/20 bg-info/60 text-info-foreground",
  neutral: "border-border bg-muted/60 text-foreground",
  danger: "border-danger-foreground/20 bg-danger/60 text-danger-foreground",
  violet: "border-violet-foreground/20 bg-violet/60 text-violet-foreground",
};

export function CustomerServiceDetails({ service, pricing, open, onClose, initialTab = "overview" }: {
  service: CustomerService | null;
  pricing: Pricing | undefined;
  open: boolean;
  onClose: () => void;
  initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  useEffect(() => { if (open) setTab(initialTab); }, [open, initialTab, service?.code]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; };
  }, [open, onClose]);

  if (!open || !service) return null;
  const s = service;
  const status = serviceStatus(s);

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label={`${s.name} details`}
        className="sheet relative flex h-full w-full max-w-3xl flex-col bg-background shadow-2xl">
        <header className="border-b bg-gradient-to-br from-accent to-card px-5 pb-4 pt-5 sm:px-7">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-cta">
                <Icon name={serviceIcon(s.code)} className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">My service</p>
                <h2 className="truncate text-xl font-extrabold tracking-tight">{s.name}{s.round ? ` · round ${s.round}` : ""}</h2>
              </div>
            </div>
            <button aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <StatusPill tone={status.tone} dot>{status.label}</StatusPill>
            <StatusPill tone={isPayLater(s) ? "warning" : "success"} icon="rupee">{payLabel(s)}</StatusPill>
          </div>
          <div className="mt-5"><ServiceStepper service={s} /></div>
          <nav className="-mb-4 mt-5 flex gap-1 overflow-x-auto" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                className={cn("flex shrink-0 items-center gap-1.5 border-b-2 px-3 pb-3 pt-1 text-sm font-semibold transition-colors",
                  tab === t.id ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>
                <Icon name={t.icon} className="h-4 w-4" /> {t.label}
              </button>
            ))}
          </nav>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-6 sm:px-7">
          {tab === "overview" && <Overview s={s} onGo={setTab} />}
          {tab === "documents" && <Documents s={s} />}
          {tab === "payment" && <Payment s={s} pricing={pricing} />}
          {tab === "report" && <Report s={s} onGo={setTab} />}
        </div>
      </aside>
    </div>
  );
}

function Card({ title, icon, action, children }: { title: string; icon: IconName; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border bg-card p-5 shadow-card">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-accent-foreground"><Icon name={icon} className="h-4 w-4" /></span>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right font-semibold">{children}</dd>
    </div>
  );
}

function Overview({ s, onGo }: { s: CustomerService; onGo: (t: Tab) => void }) {
  const next = nextStep(s);
  const ready = statusKey(s.status) === "REPORT_READY";
  return (
    <>
      <div className={cn("flex items-start gap-3 rounded-2xl border p-4", toneBox[next.tone])}>
        <Icon name={next.icon} className="mt-0.5 h-5 w-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wider opacity-80">Next step</p>
          <p className="mt-0.5 text-sm font-semibold">{next.text}</p>
        </div>
        {canUploadNow(s) && <UploadButton service={s} />}
        {ready && s.document && <Button size="sm" className="rounded-lg" onClick={() => onGo("report")}><Icon name="report" /> View report</Button>}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <QuickTile icon="file" label="Document" value={s.document ? "Uploaded" : "Not yet"} onClick={() => onGo("documents")} />
        <QuickTile icon="rupee" label="Payment" value={payLabel(s)} onClick={() => onGo("payment")} />
        <QuickTile icon="report" label="Report" value={ready ? "Ready" : "Pending"} onClick={() => onGo("report")} />
      </div>

      <Card title="Service details" icon="clipboard">
        <dl className="divide-y">
          <Row label="Service">{s.name}</Row>
          <Row label="Status">{serviceStatus(s).label}</Row>
          {s.round ? <Row label="Round">{s.round}</Row> : null}
          {s.details.map((d) => (
            <Row key={d.key} label={d.label}>{d.value ?? <span className="font-normal text-muted-foreground">Not given</span>}</Row>
          ))}
        </dl>
      </Card>
    </>
  );
}

function QuickTile({ icon, label, value, onClick }: { icon: IconName; label: string; value: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="group flex items-center gap-3 rounded-2xl border bg-card p-4 text-left shadow-card transition-all hover:-translate-y-0.5 hover:border-primary/40">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent text-accent-foreground"><Icon name={icon} className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</span>
        <span className="block truncate text-sm font-bold">{value}</span>
      </span>
      <Icon name="right" className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}

const fileSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

function Documents({ s }: { s: CustomerService }) {
  const { opening, view } = useServiceDocument(s);
  const doc = s.document;
  const locked = !s.requested && !canUploadNow(s) && !!doc;
  const limits = useUploadLimits();
  return (
    <Card title="Uploaded document" icon="file"
      action={locked ? <span className="flex items-center gap-1 text-xs text-muted-foreground"><Icon name="lock" className="h-3.5 w-3.5" /> Locked</span> : undefined}>
      {doc ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/40 p-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon name="file" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{doc.name}</p>
            <p className="text-xs text-muted-foreground">{fileSize(doc.size_bytes)} · {doc.content_type}</p>
          </div>
          <Button size="sm" variant="outline" className="rounded-lg" disabled={opening} onClick={view}>
            <Icon name="eye" /> {opening ? "Opening…" : "View"}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-foreground"><Icon name="cloudupload" className="h-6 w-6" /></span>
          <p className="text-sm font-semibold">No document yet</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            {s.requested
              ? isPayLater(s) ? "Uploads open once your BA stands guarantor." : "Uploads open once your BA confirms your payment."
              : `${formatsLabel(limits.allowed_types)}, up to ${sizeLabel(limits.max_bytes)}.`}
          </p>
        </div>
      )}
      {isRejected(s) && (
        <p className="mt-3 rounded-xl bg-warning/50 px-3 py-2 text-sm text-warning-foreground">This document was rejected. Please upload a corrected one.</p>
      )}
      {canUploadNow(s) && (
        <div className="mt-4"><UploadButton service={s} label={doc ? "Upload again" : "Upload document"} /></div>
      )}
      <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name="info" className="h-3.5 w-3.5" /> Documents are locked once approved.
      </p>
    </Card>
  );
}

function Payment({ s, pricing }: { s: CustomerService; pricing: Pricing | undefined }) {
  const dues = useMyDues();
  const price = s.prices[paidMode(s.payment_mode)];
  const owed = dues.data?.dues.find((d) => d.code === dueCode(s))?.amount ?? null;
  const mode = readPaymentMode(s.payment_mode) ?? (s.requested ? payLabel(s) : null);
  const processing = statusKey(s.payment_status) === "PROCESSING";
  const paid = statusKey(s.payment_status) === "PAID";
  return (
    <>
      <div className="rounded-2xl bg-gradient-to-br from-primary to-navy p-5 text-primary-foreground shadow-cta">
        <p className="text-[11px] font-bold uppercase tracking-wider opacity-80">Service charge</p>
        <p className="mt-1 text-3xl font-extrabold tabular-nums">{inr(price.total)}</p>
        <p className="mt-1 text-xs opacity-80">{pricing ? `Including ${gstText(pricing)}` : "Including GST"}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold">{mode ?? "—"}</span>
          <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold">
            {s.requested ? "Awaiting BA" : processing ? "Processing" : paid ? "Paid" : s.payment_status ?? "—"}
          </span>
        </div>
      </div>

      {owed !== null && owed > 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-warning-foreground/20 bg-warning/60 p-4 text-warning-foreground">
          <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="text-sm font-bold">{inr(owed)} still due</p>
            <p className="text-xs">Your BA paid this on your behalf. Your report opens once they confirm you have paid them back.</p>
          </div>
        </div>
      )}

      <Card title="Price breakdown" icon="receipt">
        <dl className="divide-y">
          <Row label="Service fee">{inr(price.fee)}</Row>
          {price.discount > 0 && <Row label="Pay now discount"><span className="text-success-foreground">− {inr(price.discount)}</span></Row>}
          <Row label="Taxable amount">{inr(price.taxable)}</Row>
          <Row label={pricing ? gstText(pricing) : "GST"}>{inr(price.gst)}</Row>
          <div className="flex items-center justify-between gap-4 pt-3 text-base">
            <dt className="font-bold">Total</dt>
            <dd className="font-extrabold tabular-nums">{inr(price.total)}</dd>
          </div>
        </dl>
      </Card>

      <Card title="Transaction" icon="hash">
        <dl className="divide-y">
          <Row label="Payment mode">{mode ?? "—"}</Row>
          <Row label="Payment status">{s.requested ? "Waiting for your BA" : s.payment_status ?? "—"}</Row>
          <Row label="Transaction ID">
            {s.transaction_id ? <span className="font-mono text-xs">{s.transaction_id}</span> : <span className="font-normal text-muted-foreground">{isPayLater(s) ? "Not yet" : "Not applicable"}</span>}
          </Row>
        </dl>
      </Card>
    </>
  );
}

function Report({ s, onGo }: { s: CustomerService; onGo: (t: Tab) => void }) {
  if (!s.document) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed bg-card p-10 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-accent text-accent-foreground"><Icon name="report" className="h-6 w-6" /></span>
        <p className="text-sm font-semibold">No report yet</p>
        <p className="max-w-sm text-xs text-muted-foreground">Your report is prepared after you upload your document.</p>
        {canUploadNow(s) && <Button size="sm" variant="outline" className="mt-2 rounded-lg" onClick={() => onGo("documents")}>Go to documents</Button>}
      </div>
    );
  }
  return <CustomerAnalysisReport service={s} />;
}
