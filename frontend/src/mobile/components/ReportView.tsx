import { useState, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { ApiError } from '@/api/client';
import {
  dueCode, reportPdfPath, useConfirmCustomerPaid, useCustomerDues, useServiceReportAnnexures,
  useServiceReportSummary, type CustomerService, type ReportAnnexures, type ReportSummary,
} from '@/api/services';
import { myReportPdfPath, useMyDues, useMyServiceReportAnnexures, useMyServiceReportSummary } from '@/api/customer';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { inrShort } from '@/lib/format';
import { READINESS_COPY, financialFigures, reportView, useAnalysisCountdown } from '@/lib/reportState';
import { CheckCircleOutlineIcon, WarningIcon, ClockIcon } from './Icons';
import { DocViewer } from '../ui/DocViewer';
import dprProfileIcon from '../images/dpr_analysis_profile_icon.png';
import mustFixIcon from '../images/must_fix_icon.png';
import shouldFixIcon from '../images/should_fix_icon.png';
import goodToFixIcon from '../images/good_to_fix_icon.png';
import projectCostIcon from '../images/project_cost_icon.png';
import requestedLoanIcon from '../images/requested_loan_icon.png';
import promoterIcon from '../images/promoter_contribution_icon.png';
import dscrIcon from '../images/average_dscr_icon.png';
import clarificationsIcon from '../images/clarifications_icon.png';
import evidenceIcon from '../images/evidence_referance_icon.png';
import versionIcon from '../images/version_icon.png';
import pdfIcon from '../images/pdf_icon.png';
import annexuresIcon from '../images/view_annexures_icon.png';
import './ReportView.css';
import { nameOverrideNote } from '@/lib/dprMismatch';

/**
 * A service's DPR analysis report in the colleague's design, on the real
 * report-summary API. The states (checking, none, running with a countdown,
 * failed, locked for Pay later payment, ready) come from lib/reportState,
 * the same reading as the web ReportSummarySection. PDF and annexures open
 * full-screen from the authenticated endpoints.
 */

function Countdown({ startedAt }: { startedAt: string }) {
  const c = useAnalysisCountdown(startedAt);
  if (!c) return null;
  return (
    <div className="an-countdown" role="status">
      <div className="an-countdown-row">
        <ClockIcon width="22" height="22" />
        <div>
          <b>{c.overdue ? 'Taking a little longer than usual' : 'The report is being prepared'}</b>
          <span>
            {c.overdue
              ? 'It will appear here as soon as it is ready.'
              : `Ready in about ${c.minutes} minutes. This updates by itself.`}
          </span>
        </div>
        {!c.overdue && <span className="an-countdown-time">{c.mmss}</span>}
      </div>
      <div className="an-countdown-bar" aria-hidden><i style={{ width: `${c.overdue ? 100 : c.percentDone}%` }} /></div>
    </div>
  );
}

function ReportBody({ summary, title, pdfPath, annexures, showAnnexures, onToggleAnnexures, paymentDue, actions }: {
  summary: UseQueryResult<ReportSummary>;
  title: string;
  pdfPath: string;
  /** Loaded only while shown (the caller enables the query on showAnnexures). */
  annexures: UseQueryResult<ReportAnnexures>;
  showAnnexures: boolean;
  onToggleAnnexures: () => void;
  /** Shown while a Pay later customer still owes the amount. */
  paymentDue: ReactNode;
  /** Extra buttons under the report (e.g. Payments on the BA side). */
  actions?: ReactNode;
}) {
  const [viewingPdf, setViewingPdf] = useState(false);
  const error = summary.error instanceof ApiError ? summary.error : null;
  const view = reportView(summary.data, summary.isPending, error);

  const head = (badges?: ReactNode) => (
    <>
      <div className="an-head">
        <img src={dprProfileIcon} alt="" className="an-head-icon" />
        <div>
          <h2>{title}</h2>
          <p>Review the project assessment, financial overview, and recommended corrections.</p>
        </div>
      </div>
      {badges && <div className="an-badges">{badges}</div>}
    </>
  );

  if (view.kind !== 'ready') {
    return (
      <section className="ac-card an-card">
        {head(
          view.kind === 'running' ? <span className="an-badge amber"><ClockIcon width="14" height="14" /> In analysis</span>
            : view.kind === 'payment_due' ? <span className="an-badge amber"><WarningIcon /> Payment due</span>
            : view.kind === 'failed' ? <span className="an-badge red"><WarningIcon /> Analysis failed</span>
            : undefined,
        )}
        {view.kind === 'pending' && <p className="an-state">Checking for a report…</p>}
        {view.kind === 'none' && <p className="an-state">No analysis has been run for this document yet.</p>}
        {view.kind === 'running' && <Countdown startedAt={view.startedAt} />}
        {view.kind === 'payment_due' && paymentDue}
        {view.kind === 'failed' && (
          <p className="an-state">
            <b>The analysis could not be completed.</b> Upload the document again to retry. If it fails again, contact support.
          </p>
        )}
        {view.kind === 'locked' && (
          <div className="an-state">
            Analysis {view.status ? `is ${view.status.toLowerCase()}` : 'is not available yet'}. This updates automatically once it finishes.
            {view.reasons.length > 0 && <ul>{view.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
          </div>
        )}
        {view.kind === 'error' && <p className="an-state" style={{ color: '#b91c1c' }}>{view.message}</p>}
        {actions && <div className="an-actions">{actions}</div>}
      </section>
    );
  }

  const s = view.summary;
  const readiness = READINESS_COPY[s.readiness_status];
  const fig = financialFigures(s);
  const summaryRows = [
    { key: 'must', title: 'Must Fix', sub: 'Critical corrections', count: s.must_fix_count, icon: mustFixIcon },
    { key: 'should', title: 'Should Fix', sub: 'Recommended corrections', count: s.should_fix_count, icon: shouldFixIcon },
    { key: 'good', title: 'Good to Fix', sub: 'Optional improvements', count: s.good_to_fix_count, icon: goodToFixIcon },
  ];
  const figures = [
    { label: 'Project Cost', value: fig.projectCost !== null ? inrShort(fig.projectCost) : null, empty: 'Not available', icon: projectCostIcon },
    { label: 'Requested Loan', value: fig.requestedLoan !== null ? inrShort(fig.requestedLoan) : null, empty: 'Not available', icon: requestedLoanIcon },
    { label: 'Promoter Contribution', value: fig.promoterContribution !== null ? inrShort(fig.promoterContribution) : null, empty: 'Not available', icon: promoterIcon },
    { label: 'First Repayment Year DSCR', value: fig.firstYearDscr !== null ? fig.firstYearDscr.toFixed(2) : null, empty: 'Not computable', icon: dscrIcon },
  ];
  const infoRows = [
    { icon: clarificationsIcon, text: `${s.outstanding_clarifications_count} outstanding corrections/clarifications.` },
    { icon: evidenceIcon, text: `${s.evidence_references_count} evidence references.` },
    { icon: versionIcon, text: `Version ${s.version}.` },
  ];

  return (
    <section className="ac-card an-card">
      {head(
        <>
          <span className={`an-badge ${readiness.tone === 'success' ? 'green' : readiness.tone === 'warning' ? 'amber' : 'grey'}`}>
            {readiness.tone === 'success' ? <CheckCircleOutlineIcon /> : <WarningIcon />} {readiness.label}
          </span>
          {s.critical_findings_count > 0 && (
            <span className="an-badge red"><WarningIcon /> {s.critical_findings_count} critical finding(s)</span>
          )}
        </>,
      )}

      <div className="an-divider" />

      {nameOverrideNote(s.name_override) && <p className="an-override">{nameOverrideNote(s.name_override)}</p>}

      <h3 className="an-title">Correction Summary</h3>
      <div className="an-summary">
        {summaryRows.map((r) => (
          <div key={r.key} className={`an-sum an-sum-${r.key}`}>
            <img src={r.icon} alt="" className="an-sum-icon" />
            <div className="an-sum-text">
              <h4>{r.title}</h4>
              <p>{r.sub}</p>
            </div>
            <span className="an-sum-count">{r.count}</span>
          </div>
        ))}
      </div>

      <div className="an-title-row">
        <h3 className="an-title">Financial Overview</h3>
        <span className="an-title-note">Extracted DPR Figures</span>
      </div>
      <div className="an-figures">
        {figures.map((f) => (
          <div key={f.label} className={`an-fig ${f.value !== null ? 'has-value' : ''}`}>
            <img src={f.icon} alt="" className="an-fig-icon" />
            <p className="an-fig-label">{f.label}</p>
            <p className="an-fig-value">{f.value ?? f.empty}</p>
          </div>
        ))}
      </div>

      <h3 className="an-subtitle">Report Information</h3>
      <ul className="an-info">
        {infoRows.map((r) => (
          <li key={r.text}>
            <img src={r.icon} alt="" />
            <span>{r.text}</span>
          </li>
        ))}
      </ul>

      <div className="an-divider" />

      <p className="an-ready">Assessment ready for review and export.</p>
      <div className="an-actions">
        {actions}
        <button type="button" className="an-btn-primary" onClick={() => setViewingPdf(true)}>
          <img src={pdfIcon} alt="" /> View / Download PDF
        </button>
        <button type="button" className="an-btn-outline" onClick={onToggleAnnexures} aria-expanded={showAnnexures}>
          <img src={annexuresIcon} alt="" /> {showAnnexures ? 'Hide Annexures' : 'View Annexures'}
        </button>
      </div>

      {showAnnexures && (
        <div style={{ marginTop: 12 }}>
          {annexures.isPending ? (
            <p className="an-state">Loading annexures…</p>
          ) : annexures.isError ? (
            <p className="an-state" style={{ color: '#b91c1c' }}>{annexures.error.message}</p>
          ) : (
            <pre className="m-pre">{JSON.stringify(annexures.data, null, 2)}</pre>
          )}
        </div>
      )}

      <DocViewer path={viewingPdf ? pdfPath : null} name={`${title}.pdf`} onClose={() => setViewingPdf(false)} />
    </section>
  );
}

function DuePanel({ owed, note, children, onCheck, checking }: {
  owed: number | null; note: string; children?: ReactNode; onCheck: () => void; checking: boolean;
}) {
  return (
    <div className="an-due">
      <h4>The report is ready: payment due</h4>
      <p>
        This service was paid by Pay later{owed !== null ? <>, so <b>{inrShort(owed)}</b> is still due</> : ''}.
        The report opens once the payment is received.
      </p>
      {owed !== null && (
        <div className="an-due-qr">
          <UpiQr text={upiLink(UPI_ID, owed, 'LAS report')} size={150} />
          <small>Scan with any UPI app · pay to {UPI_ID}</small>
        </div>
      )}
      <p>{note}</p>
      <div className="an-actions">
        {children}
        <button type="button" className="an-btn-outline" disabled={checking} onClick={onCheck}>
          {checking ? 'Checking…' : 'Check payment status'}
        </button>
      </div>
    </div>
  );
}

/** BA side: a customer's service report, with "Customer has paid" while a Pay later amount is owed. */
export function BdReportCard({ bdId, personId, service, actions }: {
  bdId: string; personId: string; service: CustomerService; actions?: ReactNode;
}) {
  const enabled = !!service.document;
  const summary = useServiceReportSummary(bdId, personId, service.code, enabled);
  const dues = useCustomerDues(bdId, personId);
  const confirm = useConfirmCustomerPaid(bdId, personId);
  const [showAnnexures, setShowAnnexures] = useState(false);
  const annexures = useServiceReportAnnexures(bdId, personId, service.code, enabled && showAnnexures);
  const owed = dues.data?.dues.find((d) => d.code === dueCode(service))?.amount ?? null;
  if (!enabled) return null;
  return (
    <ReportBody
      summary={summary}
      title={`${service.name} Report`}
      pdfPath={reportPdfPath(bdId, personId, service.code)}
      annexures={annexures}
      showAnnexures={showAnnexures}
      onToggleAnnexures={() => setShowAnnexures((v) => !v)}
      actions={actions}
      paymentDue={
        <DuePanel owed={owed} checking={summary.isFetching || dues.isFetching}
          onCheck={() => { void dues.refetch(); void summary.refetch(); }}
          note="You stood guarantor for this payment. Neither you nor the customer can open the report until the customer pays you and you confirm it here.">
          <button type="button" className="an-btn-primary" disabled={confirm.isPending}
            onClick={() => confirm.mutate([dueCode(service)])}>
            {confirm.isPending ? 'Confirming…' : 'Customer has paid'}
          </button>
          {confirm.isError && <p style={{ color: '#b91c1c', fontSize: 12 }}>Could not record the payment. Please try again.</p>}
        </DuePanel>
      }
    />
  );
}

/** Customer side: my own service report; locked until my BA confirms a Pay later payment. */
export function CustomerReportCard({ service }: { service: CustomerService }) {
  const enabled = !!service.document;
  const summary = useMyServiceReportSummary(service.code, enabled);
  const dues = useMyDues();
  const [showAnnexures, setShowAnnexures] = useState(false);
  const annexures = useMyServiceReportAnnexures(service.code, enabled && showAnnexures);
  const owed = dues.data?.dues.find((d) => d.code === dueCode(service))?.amount ?? null;
  if (!enabled) return null;
  return (
    <ReportBody
      summary={summary}
      title={`${service.name} Report`}
      pdfPath={myReportPdfPath(service.code)}
      annexures={annexures}
      showAnnexures={showAnnexures}
      onToggleAnnexures={() => setShowAnnexures((v) => !v)}
      paymentDue={
        <DuePanel owed={owed} checking={summary.isFetching || dues.isFetching}
          onCheck={() => { void dues.refetch(); void summary.refetch(); }}
          note="Once your BA confirms they have received it, the report opens here." />
      }
    />
  );
}
