import { useEffect, useRef, useState, type ReactElement, type ReactNode, type SVGProps } from 'react';
import { useMyDues, useUploadMyDocument, useUploadMyDocumentForAnalysis } from '@/api/customer';
import { dueCode, type CustomerService, type Pricing } from '@/api/services';
import type { Tone } from '@/components/ui/StatusPill';
import { readPaymentMode } from '@/lib/customerStatus';
import { fileSize } from '@/lib/feedback';
import { inr } from '@/lib/format';
import { gstText, paidMode } from '@/lib/pricing';
import { useReportEtaMinutes } from '@/lib/reportState';
import {
  SERVICE_STEPS, canUploadNow, customerUploadMessage, isPayLater, isRejected, nextStep, payLabel, serviceProgress,
  serviceStatus, statusKey,
} from '@/lib/serviceProgress';
import { DPR_CHECKING, acceptAttr, fileProblem, formatsLabel, sizeLabel, useUploadLimits } from '@/lib/uploads';
import { CustomerReportCard } from '../../components/ReportView';
import { CopyButton } from '../bae/PaymentOverview';
import { DocViewer } from '../../ui/DocViewer';
import { errorText } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import { useSheet } from '../../ui/useSheet';
import './ServiceDetailsSheet.css';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { readNameMismatch, useNameMismatchFlow } from '@/lib/dprMismatch';
import DprMismatchModal from '../../components/DprMismatchModal';

/* ---------- icons ---------- */
type P = SVGProps<SVGSVGElement>;
const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.8, 'aria-hidden': true } as const;
const Ic = {
  close: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} strokeWidth="2" {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>,
  grid: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="4" y="4" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" /></svg>,
  doc: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></svg>,
  rupee: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M7 5h10M7 9.5h10M10 5c3.5 0 5 1.5 5 4.5S13 14 10 14H8l7 6" /></svg>,
  report: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 17v-2M12 17v-4M15 17v-6" /></svg>,
  check: (p: P) => <svg viewBox="0 0 24 24" width="16" height="16" {...svg} strokeWidth="2.4" {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>,
  checkCircle: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.7 2.7L16 9.7" /></svg>,
  clock: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></svg>,
  arrow: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M5 12h14M13 6l6 6-6 6" /></svg>,
  clipboard: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" /></svg>,
  lock: (p: P) => <svg viewBox="0 0 24 24" width="16" height="16" {...svg} {...p}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  eye: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  info: (p: P) => <svg viewBox="0 0 24 24" width="15" height="15" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>,
  upload: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="2" {...p}><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></svg>,
  receipt: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" /><path d="M9 8h6M9 11.5h6M9 15h3.5" /></svg>,
  hash: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16" /></svg>,
  alert: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5h.01" /></svg>,
  chart: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M8.5 16v-3M12 16V8M15.5 16v-5" /></svg>,
  cloud: (p: P) => <svg viewBox="0 0 24 24" width="24" height="24" {...svg} {...p}><path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8M12 20v-8M9 14.5l3-3 3 3" /></svg>,
};

export type DetailTab = 'overview' | 'documents' | 'payment' | 'report';

const TABS: { id: DetailTab; label: string; icon: (p: P) => ReactElement }[] = [
  { id: 'overview', label: 'Overview', icon: Ic.grid },
  { id: 'documents', label: 'Documents', icon: Ic.doc },
  { id: 'payment', label: 'Payment', icon: Ic.rupee },
  { id: 'report', label: 'Report', icon: Ic.report },
];

/** Web status tones onto the colleague's badge colours. */
export const toneClass = (t: Tone) =>
  t === 'success' ? 'green' : t === 'warning' || t === 'danger' ? 'amber' : t === 'neutral' ? 'grey' : 'blue';

const customerDocumentPath = (code: string) => `customer/services/${encodeURIComponent(code)}/document`;

type Row = [label: string, value: ReactNode, cls?: string] | false | null | undefined;
function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="sd-rows">
      {rows.filter((r): r is [string, ReactNode, string?] => !!r).map(([k, v, cls]) => (
        <div key={k}><dt>{k}</dt><dd className={cls}>{v}</dd></div>
      ))}
    </dl>
  );
}

function Card({ icon: Icon, title, right, children }: { icon: (p: P) => ReactElement; title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="sd-card">
      <div className="sd-card-head">
        <span className="sd-card-icon"><Icon /></span>
        <h3>{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

/** Upload of one service's document: a DPR goes through document-with-analysis so its analysis starts at once. */
function useDocumentUpload(s: CustomerService) {
  const toast = useMToast();
  const plain = useUploadMyDocument();
  const analysed = useUploadMyDocumentForAnalysis();
  const upload = s.analysed ? analysed : plain;
  const limits = useUploadLimits();
  const etaMinutes = useReportEtaMinutes();
  const [problem, setProblem] = useState<string | null>(null);
  // A DPR not in my name: asked "analyse it anyway?" (lib/dprMismatch).
  const mismatch = useNameMismatchFlow();
  const sendAnalysed = (file: File, acceptNameMismatch = false) =>
    analysed.mutate({ code: s.code, file, acceptNameMismatch }, {
      onSuccess: (res) => {
        mismatch.close();
        const msg = customerUploadMessage(file.name, res, etaMinutes);
        if (msg.ok) toast.success(msg.text);
        else toast.warning(msg.text);
      },
      onError: (e) => { mismatch.catch(file, e); },
    });
  const onFile = (file: File | undefined) => {
    if (!file) return;
    const bad = fileProblem(file, limits);
    setProblem(bad);
    if (bad) return;
    if (!s.analysed) {
      plain.mutate({ code: s.code, file }, { onSuccess: () => toast.success(customerUploadMessage(file.name, null, etaMinutes).text) });
      return;
    }
    sendAnalysed(file);
  };
  const error = problem ?? (upload.isError && !readNameMismatch(upload.error) ? errorText(upload.error) : null);
  const mismatchModal = (
    <DprMismatchModal flow={mismatch} busy={analysed.isPending}
      onProceed={() => mismatch.pending && sendAnalysed(mismatch.pending.file, true)} />
  );
  return { upload, onFile, error, limits, mismatchModal };
}

/* ---------- tabs ---------- */
function Overview({ s, go }: { s: CustomerService; go: (t: DetailTab, pick?: boolean) => void }) {
  const next = nextStep(s);
  const ready = statusKey(s.status) === 'REPORT_READY';
  const upload = canUploadNow(s);
  const tone = next.tone === 'success' ? '' : next.tone === 'warning' || next.tone === 'danger' ? 'amber' : 'blue';
  const NextIcon = next.icon === 'upload' ? Ic.upload : next.icon === 'clock' ? Ic.clock : next.icon === 'alert' ? Ic.alert
    : next.icon === 'chartsearch' ? Ic.chart : next.icon === 'info' ? Ic.info : Ic.checkCircle;

  const tiles: { tab: DetailTab; icon: (p: P) => ReactElement; label: string; value: string }[] = [
    { tab: 'documents', icon: Ic.doc, label: 'Document', value: s.document ? 'Uploaded' : 'Not yet' },
    { tab: 'payment', icon: Ic.rupee, label: 'Payment', value: payLabel(s) },
    { tab: 'report', icon: Ic.report, label: 'Report', value: ready ? 'Ready' : 'Pending' },
  ];

  return (
    <>
      <div className={`sd-next ${tone}`}>
        <NextIcon className="sd-next-icon" />
        <div>
          <span>Next step</span>
          <p>{next.text}</p>
        </div>
        {upload && (
          <button type="button" className="sd-next-btn" onClick={() => go('documents', true)}>
            <Ic.upload /> Upload
          </button>
        )}
        {!upload && ready && s.document && (
          <button type="button" className="sd-next-btn" onClick={() => go('report')}>
            <Ic.report /> View report
          </button>
        )}
      </div>

      <div className="sd-tiles">
        {tiles.map((t) => (
          <button key={t.tab} type="button" className="sd-tile" onClick={() => go(t.tab)}>
            <span className="sd-tile-icon"><t.icon /></span>
            <span className="sd-tile-text"><span>{t.label}</span><strong>{t.value}</strong></span>
            <Ic.arrow className="sd-tile-arrow" />
          </button>
        ))}
      </div>

      <Card icon={Ic.clipboard} title="Service details">
        <Rows
          rows={[
            ['Service', s.name],
            ['Status', serviceStatus(s).label],
            !!s.round && ['Round', String(s.round)],
            ...s.details.map((d): Row => [d.label, d.value ?? 'Not given', d.value ? undefined : 'muted']),
          ]}
        />
      </Card>
    </>
  );
}

function Documents({ s, pickOnOpen }: { s: CustomerService; pickOnOpen: boolean }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [viewing, setViewing] = useState(false);
  const { upload, onFile, error, limits, mismatchModal } = useDocumentUpload(s);
  const doc = s.document;
  const can = canUploadNow(s);
  const locked = !s.requested && !can && !!doc;
  const busy = upload.isPending;

  // "Upload" on the Overview opens the file picker straight away.
  useEffect(() => {
    if (pickOnOpen && can) inputRef.current?.click();
  }, [pickOnOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  if (s.requested) {
    return (
      <Card icon={Ic.doc} title="Documents" right={<span className="sd-locked"><Ic.lock /> Locked</span>}>
        <p className="sd-muted">
          {isPayLater(s) ? 'Uploads open once your BA stands guarantor.' : 'Uploads open once your BA confirms your payment.'}
        </p>
      </Card>
    );
  }

  return (
    <Card icon={Ic.doc} title="Uploaded document" right={locked ? <span className="sd-locked"><Ic.lock /> Locked</span> : null}>
      {doc ? (
        <div className="sd-file">
          <span className="sd-file-icon"><Ic.doc /></span>
          <div className="sd-file-text">
            <strong title={doc.name}>{doc.name}</strong>
            <span>{fileSize(doc.size_bytes)} · {doc.content_type}</span>
          </div>
          <button type="button" className="sd-btn-outline" onClick={() => setViewing(true)}>
            <Ic.eye /> View
          </button>
        </div>
      ) : (
        <div className="sd-empty dashed">
          <span className="sd-empty-icon"><Ic.cloud /></span>
          <strong>No document yet</strong>
          <span>{formatsLabel(limits.allowed_types)}, up to {sizeLabel(limits.max_bytes)}.</span>
        </div>
      )}
      {isRejected(s) && <p className="sd-error">This document was rejected. Please upload a corrected one.</p>}
      {mismatchModal}
      {can && (
        <button type="button" className={doc ? 'sd-replace' : 'sd-btn-primary sd-upload-btn'} disabled={busy}
          onClick={() => inputRef.current?.click()}>
          <Ic.upload /> {busy ? (s.analysed ? DPR_CHECKING : 'Uploading…') : doc ? 'Upload again' : 'Upload document'}
        </button>
      )}
      <input ref={inputRef} type="file" accept={acceptAttr(limits.allowed_types)} hidden disabled={busy}
        onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      {error && <p className="sd-error">{error}</p>}
      <p className="sd-note"><Ic.info /> Documents are locked once approved.</p>
      {doc && <DocViewer path={viewing ? customerDocumentPath(s.code) : null} name={doc.name} onClose={() => setViewing(false)} />}
    </Card>
  );
}

function Payment({ s, pricing }: { s: CustomerService; pricing: Pricing | undefined }) {
  const dues = useMyDues();
  const price = s.prices[paidMode(s.payment_mode)];
  const owed = dues.data?.dues.find((d) => d.code === dueCode(s))?.amount ?? null;
  const mode = readPaymentMode(s.payment_mode) ?? (s.requested ? payLabel(s) : null);
  const key = statusKey(s.payment_status);
  const state = s.requested ? 'Awaiting BA' : key === 'PROCESSING' ? 'Processing' : key === 'PAID' ? 'Paid' : s.payment_status ?? '–';
  const gst = pricing ? gstText(pricing) : 'GST';

  return (
    <>
      <section className="sd-charge">
        <span>Service charge</span>
        <strong>{inr(price.total)}</strong>
        <p>Including {gst}</p>
        <div>
          <em>{mode ?? '–'}</em>
          <em>{state}</em>
        </div>
      </section>

      {owed !== null && owed > 0 && (
        <div className="sd-next amber sd-due">
          <Ic.alert className="sd-next-icon" />
          <div>
            <span>{inr(owed)} still due</span>
            <p>Your BA paid this on your behalf. Your report opens once they confirm you have paid them back.</p>
          </div>
        </div>
      )}

      <Card icon={Ic.receipt} title="Price breakdown">
        <Rows
          rows={[
            ['Service fee', inr(price.fee), 'strong'],
            price.discount > 0 && ['Pay now discount', `– ${inr(price.discount)}`, 'green'],
            ['Taxable amount', inr(price.taxable), 'strong'],
            [gst, inr(price.gst), 'strong'],
            ['Total', inr(price.total), 'total'],
          ]}
        />
      </Card>

      <Card icon={Ic.hash} title="Transaction">
        <Rows
          rows={[
            ['Payment mode', mode ?? '–', 'strong'],
            ['Payment status', s.requested ? 'Waiting for your BA' : s.payment_status ?? '–', 'strong'],
            ['Transaction ID', s.transaction_id
              ? <span className="sd-txn"><code>{s.transaction_id}</code> <CopyButton text={s.transaction_id} className="sd-copy" /></span>
              : isPayLater(s) ? 'Not yet' : 'Not applicable', s.transaction_id ? 'mono' : 'muted'],
          ]}
        />
      </Card>
    </>
  );
}

function Report({ s, go }: { s: CustomerService; go: (t: DetailTab) => void }) {
  if (!s.document) {
    return (
      <div className="sd-empty dashed card">
        <span className="sd-empty-icon"><Ic.report width="24" height="24" /></span>
        <strong>No report yet</strong>
        <span>Your report is prepared after you upload your document.</span>
        {canUploadNow(s) && (
          <button type="button" className="sd-btn-outline" onClick={() => go('documents')}>Go to documents</button>
        )}
      </div>
    );
  }
  return <CustomerReportCard service={s} />;
}

/* ---------- sheet ---------- */
export default function ServiceDetailsSheet({ service, pricing, onClose, initialTab = 'overview' }: {
  /** Fresh from useMyServices (looked up by code), so an upload shows at once. Null = closed. */
  service: CustomerService | null;
  pricing: Pricing | undefined;
  onClose: () => void;
  initialTab?: DetailTab;
}) {
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const [pickNow, setPickNow] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  useSheet(service !== null, onClose);

  useEffect(() => {
    setTab(initialTab);
    setPickNow(false);
  }, [service?.code, initialTab]);

  if (!service) return null;

  const s = service;
  const status = serviceStatus(s);
  const done = serviceProgress(s);
  const rejected = isRejected(s);
  const go = (t: DetailTab, pick = false) => {
    setTab(t);
    setPickNow(pick);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  return (
    <div className="sd-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sd-sheet" role="dialog" aria-modal="true" aria-labelledby="sd-title">
        <div className="sd-top">
          <div className="sd-title-row">
            <ServiceIcon code={s.code} size={52} className="solid" />
            <div>
              <p className="sd-eyebrow">My service</p>
              <h2 id="sd-title">{s.name}{s.round ? ` · round ${s.round}` : ''}</h2>
            </div>
            <button type="button" className="sd-close" aria-label="Close" onClick={onClose}><Ic.close /></button>
          </div>

          <div className="sd-badges">
            <span className={`sd-badge ${toneClass(status.tone)}`}><i /> {status.label}</span>
            <span className={`sd-badge ${isPayLater(s) ? 'later' : 'now'}`}>
              <Ic.rupee width="15" height="15" /> {payLabel(s)}
            </span>
          </div>

          <ol className="sd-steps" aria-label={`${done} of ${SERVICE_STEPS.length} steps done`}>
            {SERVICE_STEPS.map((step, i) => (
              <li key={step} className={i < done ? 'done' : i === done ? (rejected && i === 1 ? 'current problem' : 'current') : ''}>
                <span className="sd-dot">{i < done ? <Ic.check /> : rejected && i === done && i === 1 ? '!' : i + 1}</span>
                <span className="sd-step-label">{step}</span>
              </li>
            ))}
          </ol>

          <div className="sd-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => go(t.id)}>
                <t.icon /> {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sd-scroll" ref={scrollRef}>
          {tab === 'overview' && <Overview s={s} go={go} />}
          {tab === 'documents' && <Documents s={s} pickOnOpen={pickNow} />}
          {tab === 'payment' && <Payment s={s} pricing={pricing} />}
          {tab === 'report' && <Report s={s} go={go} />}
        </div>
      </div>
    </div>
  );
}
