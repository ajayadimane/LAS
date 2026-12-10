import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ApiError } from "@/api/client";
import type { AdvisoryAccuracy, AdvisoryLikelihood, AdvisoryOpinion } from "@/api/services";
import { DocumentPreview } from "@/components/DocumentPreview";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { StatusPill, type Tone } from "@/components/ui/StatusPill";
import { inrShort } from "@/lib/format";

const ACCURACY_TONE: Record<AdvisoryAccuracy, Tone> = {
  CORRECT: "success",
  MOSTLY_CORRECT: "success",
  PARTLY_CORRECT: "warning",
  INCORRECT: "danger",
};

const LIKELIHOOD: Record<AdvisoryLikelihood, { label: string; tone: Tone }> = {
  HIGH: { label: "High", tone: "success" },
  MEDIUM: { label: "Medium", tone: "info" },
  LOW: { label: "Low", tone: "warning" },
  UNLIKELY: { label: "Unlikely", tone: "danger" },
};

const AREA: Record<AdvisoryOpinion["improvements"][number]["area"], string> = {
  DPR: "DPR",
  DOCUMENTS: "Documents",
  FINANCIALS: "Financials",
  ANALYSIS: "Analysis",
};

/**
 * The expert banker's opinion on a DPR report (advisory review), shown under
 * the LAS report once both are released. Renders nothing while loading, when
 * the report has no opinion (404: reviewed before advisory review, or
 * released without one), or on any other error -- the report above it is
 * the primary content.
 */
export function ExpertReviewCard({ query, pdfPath, serviceName }: {
  query: UseQueryResult<AdvisoryOpinion, ApiError>;
  pdfPath: string;
  serviceName: string;
}) {
  const [previewing, setPreviewing] = useState(false);
  const o = query.data;
  if (!o) return null;
  const must = o.improvements.filter((i) => i.priority === "MUST");
  const should = o.improvements.filter((i) => i.priority === "SHOULD");
  const disagreed = o.finding_reviews.filter((f) => f.verdict === "DISAGREE");

  return (
    <section className="mt-6 rounded-2xl border border-primary/20 bg-accent/30 p-5" aria-label="Expert banker review">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-card text-accent-foreground">
            <Icon name="usercheck" className="h-5 w-5" />
          </span>
          <div>
            <h4 className="font-bold">Expert banker review</h4>
            <p className="text-xs text-muted-foreground">
              {o.reviewer.label} &middot; {new Date(o.reviewed_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
            </p>
          </div>
        </div>
        {o.has_pdf && (
          <Button variant="outline" size="sm" onClick={() => setPreviewing(true)}>
            <Icon name="file" className="h-4 w-4" /> Expert review PDF
          </Button>
        )}
      </div>

      <DocumentPreview
        path={previewing ? pdfPath : null}
        name={`${serviceName} expert review.pdf`}
        onClose={() => setPreviewing(false)}
      />

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Fact label="Our analysis is">
          <StatusPill tone={ACCURACY_TONE[o.accuracy]}>{o.accuracy_label}</StatusPill>
        </Fact>
        <Fact label="Chance of sanction now">
          <StatusPill tone={LIKELIHOOD[o.likelihood_as_is].tone}>{LIKELIHOOD[o.likelihood_as_is].label}</StatusPill>
        </Fact>
        <Fact label="After the improvements">
          <StatusPill tone={LIKELIHOOD[o.likelihood_after_fixes].tone}>{LIKELIHOOD[o.likelihood_after_fixes].label}</StatusPill>
        </Fact>
      </div>
      {o.sanctionable_amount_inr !== null && (
        <p className="mt-3 text-sm">
          Amount likely to be sanctioned: <b>{inrShort(o.sanctionable_amount_inr)}</b>
        </p>
      )}

      <div className="mt-4 rounded-xl bg-card px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">The banker's advice</p>
        <p className="mt-1 whitespace-pre-line text-sm">{o.customer_note}</p>
      </div>

      {(must.length > 0 || should.length > 0) && (
        <div className="mt-4">
          <h5 className="text-sm font-bold">What to improve</h5>
          <ul className="mt-2 space-y-1.5 text-sm">
            {[...must, ...should].map((i, n) => (
              <li key={n} className="flex items-start gap-2">
                <StatusPill tone={i.priority === "MUST" ? "warning" : "info"}>{i.priority === "MUST" ? "Must" : "Should"}</StatusPill>
                <span><span className="text-muted-foreground">{AREA[i.area]}:</span> {i.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(o.suitable_banks.length > 0 || o.suitable_schemes.length > 0 || o.best_bank) && (
        <div className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          {o.suitable_banks.length > 0 && (
            <div>
              <h5 className="font-bold">Banks likely to sanction</h5>
              <p className="mt-1">{o.suitable_banks.join(", ")}</p>
            </div>
          )}
          {o.suitable_schemes.length > 0 && (
            <div>
              <h5 className="font-bold">Suitable schemes</h5>
              <p className="mt-1">{o.suitable_schemes.join(", ")}</p>
            </div>
          )}
          {o.best_bank && (
            <div className="sm:col-span-2">
              <h5 className="font-bold">Best fit: {o.best_bank}</h5>
              {o.best_bank_reason && <p className="mt-1 whitespace-pre-line text-muted-foreground">{o.best_bank_reason}</p>}
            </div>
          )}
          {o.banks_to_avoid && (
            <div className="sm:col-span-2">
              <h5 className="font-bold">Banks to avoid</h5>
              <p className="mt-1 whitespace-pre-line text-muted-foreground">{o.banks_to_avoid}</p>
            </div>
          )}
        </div>
      )}

      {o.key_risks && (
        <div className="mt-4 text-sm">
          <h5 className="font-bold">Key risks a bank will see</h5>
          <p className="mt-1 whitespace-pre-line text-muted-foreground">{o.key_risks}</p>
        </div>
      )}

      {(o.missed_issues || disagreed.length > 0) && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer font-bold">On our analysis</summary>
          {o.missed_issues && (
            <p className="mt-2 whitespace-pre-line"><span className="text-muted-foreground">Missed: </span>{o.missed_issues}</p>
          )}
          {disagreed.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {disagreed.map((f) => (
                <li key={f.finding_id}>
                  The banker disagrees with "{f.title}"{f.comment ? `: ${f.comment}` : "."}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}

      <p className="mt-4 text-xs text-muted-foreground">
        Advice from an experienced banker, not a sanction or a commitment by any bank.
      </p>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-card px-3 py-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-1">{children}</div>
    </div>
  );
}
