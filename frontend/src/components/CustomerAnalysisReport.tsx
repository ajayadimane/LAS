import { useState } from "react";
import {
  myAdvisoryPdfPath,
  myReportPdfPath,
  useMyServiceAdvisory,
  useMyServiceReport,
  useMyServiceReportAnnexures,
  useMyDues,
  useMyServiceReportSummary,
} from "@/api/customer";
import { ApiError } from "@/api/client";
import { dueCode, type CustomerService } from "@/api/services";
import { DocumentPreview } from "@/components/DocumentPreview";
import { ExpertReviewCard } from "@/components/ExpertReviewCard";
import { ReportPaymentDue } from "@/components/ReportPaymentDue";
import { ReportSummarySection } from "@/components/ReportSummarySection";
import { UpiQr, upiLink } from "@/components/ui/UpiQr";
import { UPI_ID } from "@/data/catalog";
import { Icon } from "@/components/ui/Icon";
import { StatusPill } from "@/components/ui/StatusPill";

/**
 * The customer-facing mirror of AnalysisReportCard (BD's customer preview):
 * one of my own opted services' DPR analysis report, same Section 17 status
 * card (ReportSummarySection), against the customer's own `/customer/...`
 * routes rather than a BD's `/bd/customers/{id}/...` ones.
 */
export function CustomerAnalysisReport({ service }: { service: CustomerService }) {
  const enabled = !!service.document;
  const summary = useMyServiceReportSummary(service.code, enabled);
  // The full report only matters once the summary says it is released: a
  // second parallel call would just repeat the same 403 and vendor lookup.
  const query = useMyServiceReport(service.code, enabled && summary.isSuccess);
  // The expert banker's opinion is released with the report (advisory review).
  const advisory = useMyServiceAdvisory(service.code, enabled && summary.isSuccess);
  const [previewingPdf, setPreviewingPdf] = useState(false);
  const [showAnnexures, setShowAnnexures] = useState(false);
  const annexures = useMyServiceReportAnnexures(service.code, enabled && showAnnexures);
  const dues = useMyDues();
  // A follow-up's round (DPR Reanalysis) is owed under its own code.
  const owed = dues.data?.dues.find((d) => d.code === dueCode(service))?.amount ?? null;
  if (!enabled) return null;

  return (
    <div className="overflow-hidden rounded-2xl border bg-card p-5 sm:px-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-accent text-accent-foreground">
            <Icon name="chart" className="h-5 w-5" />
          </span>
          <p className="font-bold">{service.name} Report</p>
        </div>
        {query.data && (
          <StatusPill tone={query.data.status === "completed" ? "success" : "warning"}>
            {query.data.status === "completed" ? "Completed" : "Incomplete"}
          </StatusPill>
        )}
      </div>

      <DocumentPreview
        path={previewingPdf ? myReportPdfPath(service.code) : null}
        name={`${service.name} analysis report.pdf`}
        onClose={() => setPreviewingPdf(false)}
      />

      <ReportSummarySection
        summary={summary.data}
        summaryPending={summary.isPending}
        summaryError={summary.error instanceof ApiError ? summary.error : null}
        onPreviewPdf={() => setPreviewingPdf(true)}
        annexures={annexures.data}
        annexuresPending={annexures.isPending}
        annexuresError={annexures.error instanceof ApiError ? annexures.error : null}
        showAnnexures={showAnnexures}
        onToggleAnnexures={() => setShowAnnexures((v) => !v)}
        paymentDue={
          <ReportPaymentDue
            amount={owed}
            checking={summary.isFetching || dues.isFetching}
            onCheck={() => {
              void dues.refetch();
              void summary.refetch();
            }}
          >
            {owed !== null && (
              <div className="flex flex-wrap items-center gap-4">
                <UpiQr text={upiLink(UPI_ID, owed, `LAS ${service.name} report`)} size={140} />
                <div className="text-xs text-muted-foreground">
                  <p>Scan with any UPI app. Pay to {UPI_ID}.</p>
                  <p className="mt-1">Once your BA confirms they have received it, the report opens here automatically.</p>
                </div>
              </div>
            )}
          </ReportPaymentDue>
        }
      />

      <ExpertReviewCard query={advisory} pdfPath={myAdvisoryPdfPath(service.code)} serviceName={service.name} />
    </div>
  );
}
