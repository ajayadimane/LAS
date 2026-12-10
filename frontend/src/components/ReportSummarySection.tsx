import type { ApiError } from "@/api/client";
import type { ReportAnnexures, ReportSummary } from "@/api/services";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { KpiCard } from "@/components/ui/KpiCard";
import { StatusPill } from "@/components/ui/StatusPill";
import { READINESS_COPY, reportView } from "@/lib/reportState";
import { nameOverrideNote } from "@/lib/dprMismatch";
import { cn } from "@/lib/cn";
import { AnalysisCountdown } from "@/components/AnalysisCountdown";
import type { ReactNode } from "react";
import { inrShort, moneyToRupees, parseFinancialNumber } from "@/lib/format";

/**
 * Section 17's report status card: readiness, Must/Should/Good finding
 * counts, a short financial overview, outstanding corrections, evidence
 * references, and the locked/failed-render/error states. Pure presentational
 * -- the two callers (BD's AnalysisReportCard, customer's
 * CustomerAnalysisReportCard) each fetch their own data with their own
 * (bdId/personId vs. "my own") routes and pass the results in here, so the
 * card itself is written once.
 */
export function ReportSummarySection({
  summary,
  summaryPending,
  summaryError,
  onPreviewPdf,
  annexures,
  annexuresPending,
  annexuresError,
  showAnnexures,
  onToggleAnnexures,
  paymentDue,
}: {
  summary: ReportSummary | undefined;
  summaryPending: boolean;
  summaryError: ApiError | null;
  onPreviewPdf: () => void;
  annexures: ReportAnnexures | undefined;
  annexuresPending: boolean;
  annexuresError: ApiError | null;
  showAnnexures: boolean;
  onToggleAnnexures: () => void;
  /** Shown instead of the generic "not available yet" while a Pay later customer still owes the amount. */
  paymentDue?: ReactNode;
}) {
  const view = reportView(summary, summaryPending, summaryError, !!paymentDue);

  if (view.kind === "pending") {
    return <p className="mt-3 text-sm text-muted-foreground">Checking for a report…</p>;
  }

  if (view.kind === "none") {
    return <p className="mt-3 text-sm text-muted-foreground">No analysis has been run for this document yet.</p>;
  }

  if (view.kind === "payment_due") {
    return <>{paymentDue}</>;
  }

  if (view.kind === "failed") {
    return (
      <div className="mt-3 rounded-xl border border-warning-foreground/20 bg-warning/40 px-3 py-2.5 text-sm text-warning-foreground">
        <p className="font-semibold">The analysis could not be completed.</p>
        <p className="mt-0.5 text-xs">Upload the document again to retry. If it fails again, contact support.</p>
      </div>
    );
  }

  if (view.kind === "running") {
    return <AnalysisCountdown startedAt={view.startedAt} stage={view.stage} className="mt-3" />;
  }

  if (view.kind === "locked") {
    return (
      <div className="mt-3">
        <p className="text-sm text-muted-foreground">
          Analysis {view.status ? `is ${view.status.toLowerCase()}` : "is not available yet"} -- this
          updates automatically once it finishes.
        </p>
        {!!view.reasons.length && (
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
            {view.reasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
        )}
      </div>
    );
  }

  if (view.kind === "error") {
    return <p className="mt-3 text-sm text-destructive">{view.message}</p>;
  }

  if (view.kind === "empty") return null;
  const s = view.summary;

  const readiness = READINESS_COPY[s.readiness_status];
  const fo = s.financial_overview;
  const firstYearDscr = parseFinancialNumber(fo.first_year_dscr?.computed_value);

  const overrideNote = nameOverrideNote(s.name_override);

  return (
    <div className="mt-4 space-y-6">
      {overrideNote && (
        <p className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" /> {overrideNote}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={readiness.tone} icon={readiness.tone === "success" ? "checkcircle" : "alert"}>{readiness.label}</StatusPill>
        {s.critical_findings_count > 0 && (
          <StatusPill tone="danger" icon="alertcircle">{s.critical_findings_count} critical finding(s)</StatusPill>
        )}
      </div>

      <div>
        <h4 className="font-bold">Correction Summary</h4>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiCard label="Must Fix" value={s.must_fix_count} tone="warning" icon="alertcircle" toneText caption="Critical corrections" />
          <KpiCard label="Should Fix" value={s.should_fix_count} tone="info" icon="sliders" toneText caption="Recommended corrections" />
          <KpiCard label="Good to Fix" value={s.good_to_fix_count} tone="success" icon="bulb" toneText caption="Optional improvements" />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-bold">Financial Overview</h4>
          <span className="text-xs text-muted-foreground">Extracted DPR figures</span>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Overview icon="wallet" label="Project Cost" money={fo.project_cost_total} highlight />
          <Overview icon="banknote" label="Requested Loan" money={fo.requested_loan} highlight />
          <Overview icon="usercheck" label="Promoter Contribution" money={fo.promoter_contribution} />
          <Tile icon="chart" label="First Repayment Year DSCR" value={firstYearDscr !== null ? firstYearDscr.toFixed(2) : "Not computable"} muted={firstYearDscr === null} />
        </div>
      </div>

      <div>
        <p className="text-xs font-semibold text-muted-foreground">Report Information</p>
        <div className="mt-2 flex flex-wrap gap-2 text-sm">
          <InfoChip icon="clipboard">{s.outstanding_clarifications_count} outstanding corrections/clarifications.</InfoChip>
          <InfoChip icon="report">{s.evidence_references_count} evidence references.</InfoChip>
          <InfoChip icon="history">Version {s.version}.</InfoChip>
        </div>
      </div>

      {showAnnexures && (
        <div className="rounded-xl border bg-muted/30 p-3 text-sm">
          {annexuresPending ? (
            <p className="text-muted-foreground">Loading annexures…</p>
          ) : annexuresError ? (
            <p className="text-destructive">{annexuresError.message}</p>
          ) : annexures ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">
              {JSON.stringify(annexures, null, 2)}
            </pre>
          ) : null}
        </div>
      )}
      <div className="-mx-5 -mb-5 flex flex-wrap items-center justify-between gap-3 border-t bg-muted/40 px-5 py-4 sm:-mx-7 sm:px-7">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="checkcircle" className="h-3.5 w-3.5 text-primary" /> Assessment ready for review and export.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <Button variant="outline-primary" className="rounded-xl" onClick={onToggleAnnexures}>
            <Icon name="file" /> {showAnnexures ? "Hide Annexures" : "View Annexures"}
          </Button>
          <Button className="rounded-xl" onClick={onPreviewPdf}>
            <Icon name="download" /> View / Download PDF
          </Button>
        </div>
      </div>

    </div>
  );
}

function Tile({ icon, label, value, highlight, muted }: { icon: IconName; label: string; value: string; highlight?: boolean; muted?: boolean }) {
  return (
    <div className={cn("flex items-center gap-4 rounded-2xl border p-4", highlight ? "border-primary/20 bg-accent/60" : "bg-muted/30")}>
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border bg-card text-accent-foreground">
        <Icon name={icon} className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={cn("mt-0.5 text-lg font-bold tabular-nums", muted && "text-muted-foreground")}>{value}</p>
      </div>
    </div>
  );
}

function InfoChip({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2 rounded-xl border bg-muted/40 px-3.5 py-2">
      <Icon name={icon} className="h-4 w-4 text-primary" /> {children}
    </span>
  );
}

function Overview({ icon, label, money, highlight }: {
  icon: IconName; label: string; highlight?: boolean;
  money: { amount: number | string; unit: "absolute" | "lakh" | "crore" } | null;
}) {
  const rupees = money ? moneyToRupees(money) : null;
  return <Tile icon={icon} label={label} highlight={highlight} muted={rupees === null}
    value={rupees !== null ? inrShort(rupees) : "Not available"} />;
}
