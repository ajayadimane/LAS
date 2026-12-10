import { useRef, useState, type ReactNode, type SVGProps } from 'react';
import { useMyDues, useMyServiceReportSummary, useRequestServices, useUploadMyDocumentForAnalysis } from '@/api/customer';
import { analysisFailed } from '@/api/reportLock';
import {
  documentPath, dueCode, isOutcomeUnknown, useAuthorize, useCatalog, useCustomerDues, useDecline, usePayment,
  useServiceReportSummary, useUploadDocument, type CustomerService, type PaymentMode,
} from '@/api/services';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { inr, inrShort } from '@/lib/format';
import { gstText, paidMode } from '@/lib/pricing';
import { useReportEtaMinutes } from '@/lib/reportState';
import { bdUploadMessage, customerUploadMessage, followUpStage, type FollowUpStage } from '@/lib/serviceProgress';
import { DPR_CHECKING, acceptAttr, fileProblem, useUploadLimits } from '@/lib/uploads';
import { serviceArt } from '../serviceArt';
import { DocViewer } from '../ui/DocViewer';
import { Notice, errorText } from '../ui/States';
import { useMToast } from '../ui/Toast';
import { useSheet } from '../ui/useSheet';
import { CloseIcon } from './Icons';
import scannerIcon from '../images/scanner_icon.png';
import payLaterIcon from '../images/pay_later_icon.png';
import './FollowUps.css';
import '../pages/customer/ServicePayModal.css';
import { readNameMismatch, useNameMismatchFlow } from '@/lib/dprMismatch';
import DprMismatchModal from './DprMismatchModal';

/*
 * "What's next after DPR Analysis?" -- the mobile twin of the web
 * FollowUpServices (components/SubServicesPanel.tsx): for a service whose
 * report is ready, its follow-ups (DPR Reanalysis: upload the revised DPR,
 * it gets its own report; DPR Correction: the LAS team delivers the corrected
 * DPR). Each is a service in iWallet with its own round, ordered like any
 * other: the BA pays (Pay now / Pay later with both consents), the customer
 * requests and the BA authorizes or declines. Re-ordering waits while the
 * last round is owed.
 */

export type FollowUpScope = { viewer: 'bd'; bdId: string; personId: string } | { viewer: 'customer' };

type P = SVGProps<SVGSVGElement>;
const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const SparkIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="20" height="20" {...svg} strokeWidth="1.8" {...p}>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15v4M17 17h4" />
  </svg>
);
const HistoryIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="20" height="20" {...svg} strokeWidth="1.9" {...p}>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3 4v4h4M12 8v4.5l3 2" />
  </svg>
);
const PencilIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="20" height="20" {...svg} strokeWidth="1.9" {...p}><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></svg>
);
const PlusIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="17" height="17" {...svg} strokeWidth="2.2" {...p}><path d="M12 5v14M5 12h14" /></svg>
);
const UploadIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="17" height="17" {...svg} strokeWidth="2" {...p}><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></svg>
);
const EyeIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="17" height="17" {...svg} strokeWidth="1.9" {...p}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
);
const TickIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="2.4" {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);
export const CheckCircle = (p: P) => (
  <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="1.9" {...p}><circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.7 2.7L16 9.7" /></svg>
);
export const ClockIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="2" {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></svg>
);

const is = (value: string | null, expected: string) => (value ?? '').trim().toLowerCase() === expected.toLowerCase();

/** One "What's next" card per service that has follow-ups; each shows only once its report is ready. */
export default function FollowUps({ scope, services }: { scope: FollowUpScope; services: CustomerService[] }) {
  const parents = services.filter((p) => !p.parent && services.some((s) => s.parent === p.code) && is(p.status, 'Report ready'));
  if (parents.length === 0) return null;
  return scope.viewer === 'bd'
    ? <BdFollowUps scope={scope} parents={parents} services={services} />
    : <MyFollowUps parents={parents} services={services} />;
}

function BdFollowUps({ scope, parents, services }: {
  scope: Extract<FollowUpScope, { viewer: 'bd' }>; parents: CustomerService[]; services: CustomerService[];
}) {
  const dues = useCustomerDues(scope.bdId, scope.personId);
  const owed = dues.data?.dues.map((d) => d.code) ?? [];
  return <>{parents.map((p) => <Panel key={p.code} scope={scope} parent={p} services={services} owed={owed} />)}</>;
}

function MyFollowUps({ parents, services }: { parents: CustomerService[]; services: CustomerService[] }) {
  const dues = useMyDues();
  const owed = dues.data?.dues.map((d) => d.code) ?? [];
  return <>{parents.map((p) => <Panel key={p.code} scope={{ viewer: 'customer' }} parent={p} services={services} owed={owed} />)}</>;
}

function Panel({ scope, parent, services, owed }: {
  scope: FollowUpScope; parent: CustomerService; services: CustomerService[]; owed: string[];
}) {
  const followUps = services.filter((s) => s.parent === parent.code);
  return (
    <section className="wn-card" aria-labelledby={`wn-${parent.code}`}>
      <div className="wn-head">
        <span className="wn-head-icon"><SparkIcon /></span>
        <div>
          <h2 id={`wn-${parent.code}`}>What&apos;s next after {parent.name}?</h2>
          <p>
            {scope.viewer === 'bd'
              ? `The ${parent.name} report is ready. Follow-ups the customer can take on it.`
              : `Your ${parent.name} report is ready. Follow-ups you can take on it.`}
          </p>
        </div>
      </div>
      <div className="wn-list">
        {followUps.map((s) => <FollowUpItem key={s.code} scope={scope} service={s} owed={owed.includes(dueCode(s))} />)}
      </div>
    </section>
  );
}

function FollowUpItem({ scope, service, owed }: { scope: FollowUpScope; service: CustomerService; owed: boolean }) {
  const catalog = useCatalog().data;
  const [ordering, setOrdering] = useState(false);
  const stage = followUpStage(service);
  const canOrder = stage === 'none' || stage === 'done';
  const bd = scope.viewer === 'bd';
  const description = catalog?.services.find((c) => c.code === service.code)?.description || serviceArt(service.code).blurb;
  const saving = service.prices.pay_later.total - service.prices.pay_now.total;

  return (
    <article className={`wn-item ${canOrder ? '' : 'requested'}`}>
      <div className="wn-item-top">
        <span className="wn-icon">{service.follow_up === 'correction' ? <PencilIcon /> : <HistoryIcon />}</span>
        <div className="wn-text">
          <h3>
            {service.name}
            {!!service.round && service.round > 1 && <small className="wn-round">Round {service.round}</small>}
          </h3>
          {description && <p>{description}</p>}
        </div>
      </div>
      <div className="wn-price">
        <strong>{inrShort(service.fee)}</strong>
        <span>+ {catalog ? gstText(catalog.pricing) : 'GST'} = {inrShort(service.prices.pay_later.total)}</span>
        {saving > 0 && <em>Pay now {inrShort(service.prices.pay_now.total)}</em>}
      </div>

      <StageView scope={scope} service={service} stage={stage} owed={owed} />

      {canOrder && (
        <>
          <button type="button" className={`wn-btn ${stage === 'done' ? 'outline' : ''}`} disabled={owed} onClick={() => setOrdering(true)}>
            <PlusIcon /> {stage === 'done' ? 'Order again' : bd ? `Order ${service.name}` : `Request ${service.name}`}
          </button>
          {owed && <p className="wn-hint">Available again once the last one is paid.</p>}
        </>
      )}
      {ordering && <OrderSheet scope={scope} service={service} onClose={() => setOrdering(false)} />}
    </article>
  );
}

/** Coloured status box on a follow-up. */
export function FollowUpBox({ tone, title, children, spin }: {
  tone: 'amber' | 'green' | 'blue'; title: string; children?: ReactNode; spin?: boolean;
}) {
  return (
    <div className={`wn-status ${tone}`} role="status">
      <strong>
        {spin ? <span className="wn-spin" aria-hidden /> : tone === 'green' ? <CheckCircle /> : <ClockIcon />} {title}
      </strong>
      {children && <span>{children}</span>}
    </div>
  );
}

function StageView({ scope, service, stage, owed }: { scope: FollowUpScope; service: CustomerService; stage: FollowUpStage; owed: boolean }) {
  const bd = scope.viewer === 'bd';
  const mode = is(service.payment_mode, 'Pay later') ? 'Pay later' : 'Pay now';
  switch (stage) {
    case 'requested':
      return scope.viewer === 'bd' ? <Authorize scope={scope} service={service} /> : (
        <FollowUpBox tone="amber" title="Waiting for your BA">
          {mode === 'Pay later' ? 'Your BA is asked to stand guarantor.' : 'Your BA confirms your payment arrived.'}
        </FollowUpBox>
      );
    case 'processing':
      return (
        <FollowUpBox tone="amber" title="Payment being confirmed">
          Its result was not confirmed. Do not pay again: contact support to reconcile it first.
        </FollowUpBox>
      );
    case 'awaiting-dpr':
      return <UploadRevised scope={scope} service={service} />;
    case 'analysing':
      return scope.viewer === 'bd'
        ? <BdAnalysing scope={scope} service={service} />
        : <MyAnalysing service={service} />;
    case 'correcting':
      return (
        <FollowUpBox tone="blue" title="Our team is correcting the DPR">
          Paid · {mode}. {bd ? 'You and the customer are emailed' : 'You are emailed'} when the corrected DPR is ready.
        </FollowUpBox>
      );
    case 'done':
      return <Done scope={scope} service={service} owed={owed} />;
    default:
      return null;
  }
}

/* The iWallet status says "Docs uploaded" until the report is written back, so
 * whether the analysis is running or has failed comes from the run itself. */
function BdAnalysing({ scope, service }: { scope: Extract<FollowUpScope, { viewer: 'bd' }>; service: CustomerService }) {
  const summary = useServiceReportSummary(scope.bdId, scope.personId, service.code, true);
  return <AnalysingView scope={scope} service={service} failed={analysisFailed(summary.error)} />;
}

function MyAnalysing({ service }: { service: CustomerService }) {
  const summary = useMyServiceReportSummary(service.code, true);
  return <AnalysingView scope={{ viewer: 'customer' }} service={service} failed={analysisFailed(summary.error)} />;
}

function AnalysingView({ scope, service, failed }: { scope: FollowUpScope; service: CustomerService; failed: boolean }) {
  if (!failed) {
    return (
      <FollowUpBox tone="blue" title="Analysing the revised DPR" spin>
        {service.document?.name} · Its report appears as its own card once ready.
      </FollowUpBox>
    );
  }
  return (
    <>
      <FollowUpBox tone="amber" title="The analysis could not be completed">
        {service.document?.name} · Upload it again to retry. If it fails again, contact support.
      </FollowUpBox>
      <UploadRevised scope={scope} service={service} />
    </>
  );
}

function Done({ scope, service, owed }: { scope: FollowUpScope; service: CustomerService; owed: boolean }) {
  const [viewing, setViewing] = useState(false);
  if (service.follow_up !== 'correction') {
    return (
      <FollowUpBox tone={owed ? 'amber' : 'green'} title="Reanalysis complete">
        {owed ? 'Its report opens once the customer has paid.' : 'See the DPR Reanalysis report card.'}
      </FollowUpBox>
    );
  }
  const path = scope.viewer === 'bd'
    ? documentPath(scope.bdId, scope.personId, service.code)
    : `customer/services/${encodeURIComponent(service.code)}/document`;
  return (
    <>
      <FollowUpBox tone={owed ? 'amber' : 'green'} title="Corrected DPR ready">
        {owed ? 'It opens once the customer has paid.' : service.document?.name}
      </FollowUpBox>
      {!owed && service.document && (
        <>
          <button type="button" className="wn-btn outline" onClick={() => setViewing(true)}>
            <EyeIcon /> View / download corrected DPR
          </button>
          <DocViewer path={viewing ? path : null} name={service.document.name} onClose={() => setViewing(false)} />
        </>
      )}
    </>
  );
}

/* ---------- revised DPR upload ---------- */
function UploadRevised({ scope, service }: { scope: FollowUpScope; service: CustomerService }) {
  return scope.viewer === 'bd'
    ? <BdUpload bdId={scope.bdId} personId={scope.personId} service={service} />
    : <MyUpload service={service} />;
}

function BdUpload({ bdId, personId, service }: { bdId: string; personId: string; service: CustomerService }) {
  const upload = useUploadDocument(bdId, personId);
  const toast = useMToast();
  const eta = useReportEtaMinutes();
  const mismatch = useNameMismatchFlow();
  const send = (file: File, acceptNameMismatch = false) =>
    upload.mutate({ code: service.code, file, acceptNameMismatch }, {
      onSuccess: (res) => { mismatch.close(); toast.success(bdUploadMessage(service, res, eta)); },
      onError: (e) => { mismatch.catch(file, e); },
    });
  return (
    <>
      <UploadButton busy={upload.isPending} error={upload.isError && !readNameMismatch(upload.error) ? errorText(upload.error) : null}
        onFile={(file) => send(file)} />
      <DprMismatchModal flow={mismatch} busy={upload.isPending} bd={{ bdId, personId }}
        onProceed={() => mismatch.pending && send(mismatch.pending.file, true)} />
    </>
  );
}

function MyUpload({ service }: { service: CustomerService }) {
  const upload = useUploadMyDocumentForAnalysis();
  const toast = useMToast();
  const eta = useReportEtaMinutes();
  const mismatch = useNameMismatchFlow();
  const send = (file: File, acceptNameMismatch = false) =>
    upload.mutate({ code: service.code, file, acceptNameMismatch }, {
      onSuccess: (res) => {
        mismatch.close();
        const msg = customerUploadMessage(file.name, res, eta);
        if (msg.ok) toast.success(msg.text);
        else toast.warning(msg.text);
      },
      onError: (e) => { mismatch.catch(file, e); },
    });
  return (
    <>
      <UploadButton busy={upload.isPending} error={upload.isError && !readNameMismatch(upload.error) ? errorText(upload.error) : null}
        onFile={(file) => send(file)} />
      <DprMismatchModal flow={mismatch} busy={upload.isPending}
        onProceed={() => mismatch.pending && send(mismatch.pending.file, true)} />
    </>
  );
}

function UploadButton({ busy, error, onFile }: { busy: boolean; error: string | null; onFile: (file: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const limits = useUploadLimits();
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (file: File | undefined) => {
    if (!file) return;
    const bad = fileProblem(file, limits);
    setProblem(bad);
    if (!bad) onFile(file);
  };
  return (
    <>
      <FollowUpBox tone="blue" title="Upload the revised DPR">We analyse it again; it gets its own report.</FollowUpBox>
      <button type="button" className="wn-btn" disabled={busy} onClick={() => ref.current?.click()}>
        <UploadIcon /> {busy ? DPR_CHECKING : 'Upload revised DPR'}
      </button>
      <input ref={ref} type="file" hidden accept={acceptAttr(limits.allowed_types)} disabled={busy}
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      {(problem ?? error) && <p className="wn-error">{problem ?? error}</p>}
    </>
  );
}

/* ---------- BA authorizes (or declines) the customer's own request ---------- */
function Authorize({ scope, service }: { scope: Extract<FollowUpScope, { viewer: 'bd' }>; service: CustomerService }) {
  const authorize = useAuthorize(scope.bdId, scope.personId);
  const decline = useDecline(scope.bdId, scope.personId);
  const toast = useMToast();
  const [guarantee, setGuarantee] = useState(false);
  const later = is(service.payment_mode, 'Pay later');
  const fee = service.prices[paidMode(service.payment_mode)].total;
  const busy = authorize.isPending || decline.isPending;
  const error = authorize.error ?? decline.error;
  return (
    <div className="wn-authorize">
      <FollowUpBox tone="amber" title={`Customer request · ${later ? 'Pay later' : 'Pay now'}`}>
        {later ? undefined : "Authorize once you have confirmed the customer's QR payment arrived."}
      </FollowUpBox>
      {later && (
        <label className="spm-consent">
          <input type="checkbox" checked={guarantee} disabled={busy} onChange={(e) => setGuarantee(e.target.checked)} />
          <span>
            <strong>Stand guarantor</strong>
            <span>I know the customer, and I stand as guarantor for this fee of {inrShort(fee)} (incl. GST).</span>
          </span>
        </label>
      )}
      <div className="wn-actions">
        <button type="button" className="wn-btn" disabled={busy || (later && !guarantee)}
          onClick={() => authorize.mutate({ code: service.code, bdConsent: guarantee }, {
            onSuccess: () => toast.success(`${service.name} authorized`),
          })}>
          <TickIcon /> {authorize.isPending ? 'Authorizing…' : later ? 'Authorize & stand guarantor' : 'Payment received'}
        </button>
        <button type="button" className="wn-btn outline" disabled={busy}
          onClick={() => decline.mutate(service.code, { onSuccess: () => toast.info(`${service.name} request declined`) })}>
          {decline.isPending ? 'Declining…' : 'Decline'}
        </button>
      </div>
      {error && <PayError error={error} />}
    </div>
  );
}

/* ---------- order / request sheet ---------- */
function OrderSheet({ scope, service, onClose }: { scope: FollowUpScope; service: CustomerService; onClose: () => void }) {
  return scope.viewer === 'bd'
    ? <BdOrder bdId={scope.bdId} personId={scope.personId} service={service} onClose={onClose} />
    : <MyOrder service={service} onClose={onClose} />;
}

function BdOrder({ bdId, personId, service, onClose }: { bdId: string; personId: string; service: CustomerService; onClose: () => void }) {
  const pay = usePayment(bdId, personId);
  const toast = useMToast();
  return (
    <OrderForm bd service={service} busy={pay.isPending} error={pay.error} onClose={onClose}
      submit={(mode, bdConsent, customerConsent) =>
        pay.mutate({ services: [service.code], mode, bd_consent: bdConsent, customer_consent: customerConsent }, {
          onSuccess: (res) => {
            if (res.status_recorded) toast.success(`${service.name} ordered`);
            else toast.warning('Payment made, but not recorded on the customer.', 'Contact support; do not pay again.');
            onClose();
          },
        })} />
  );
}

function MyOrder({ service, onClose }: { service: CustomerService; onClose: () => void }) {
  const request = useRequestServices();
  const toast = useMToast();
  return (
    <OrderForm bd={false} service={service} busy={request.isPending} error={request.error} onClose={onClose}
      submit={(mode, _bd, customerConsent) =>
        request.mutate({ services: [service.code], mode, customer_consent: customerConsent }, {
          onSuccess: (res) => {
            toast.success(res.awaiting_bd
              ? mode === 'pay_later'
                ? 'Request sent to your BA. They are asked to stand guarantor.'
                : 'Payment sent to your BA to confirm.'
              : `${service.name} ordered.`);
            onClose();
          },
        })} />
  );
}

function OrderForm({ bd, service, busy, error, onClose, submit }: {
  bd: boolean; service: CustomerService; busy: boolean; error: Error | null; onClose: () => void;
  submit: (mode: PaymentMode, bdConsent: boolean, customerConsent: boolean) => void;
}) {
  const catalog = useCatalog().data;
  const [mode, setMode] = useState<PaymentMode>('pay_now');
  const [bdConsent, setBdConsent] = useState(false);
  const [customerConsent, setCustomerConsent] = useState(false);
  const unknown = isOutcomeUnknown(error);
  const locked = busy || unknown;
  const close = () => { if (!busy) onClose(); };
  useSheet(true, close);
  const consented = bd ? bdConsent && customerConsent : customerConsent;
  // A follow-up never carries the joining fee.
  const price = service.prices[mode];
  const saving = service.prices.pay_later.total - service.prices.pay_now.total;
  const go = () => submit(mode, bd && bdConsent, customerConsent);
  const choose = (m: PaymentMode) => { setMode(m); setBdConsent(false); setCustomerConsent(false); };

  return (
    <div className="spm-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="spm-modal" role="dialog" aria-modal="true" aria-labelledby="wn-order-title">
        <div className="spm-head">
          <h2 id="wn-order-title">{bd ? 'Order' : 'Request'} {service.name}</h2>
          <button type="button" className="spm-close" aria-label="Close" onClick={close} disabled={busy}>
            <CloseIcon width="20" height="20" />
          </button>
        </div>

        <div className="spm-scroll">
          <section className="spm-bill">
            <div className="spm-bill-row main">
              <span>{service.name}<small>No joining fee</small></span>
              <span>{inr(price.fee)}</span>
            </div>
            <div className="spm-bill-sep" />
            {price.discount > 0 && (
              <div className="spm-bill-row discount">
                <span><TickIcon width="15" height="15" /> Pay now discount</span>
                <span>– {inr(price.discount)}</span>
              </div>
            )}
            <div className="spm-bill-row">
              <span>{catalog ? gstText(catalog.pricing) : 'GST'}</span>
              <span>+ {inr(price.gst)}</span>
            </div>
            <div className="spm-payable">
              <span>
                <strong>Total payable</strong>
                <small>{mode === 'pay_now' ? 'Pay now price, incl. GST' : 'Pay later price, incl. GST'}</small>
              </span>
              <b>{inr(price.total)}</b>
            </div>
          </section>

          <div className="spm-options" role="radiogroup" aria-label="Payment method">
            {([
              ['pay_now', 'Pay now', bd ? 'Customer scans a UPI QR and pays at the discounted price.' : 'Pay by UPI QR, at the discounted price.', service.prices.pay_now.total],
              ['pay_later', 'Pay later', bd ? 'LAS pays from the pool now; the customer repays the full amount later.' : 'Your BA stands guarantor; full amount.', service.prices.pay_later.total],
            ] as const).map(([m, title, text, amount]) => (
              <label key={m} className={`spm-option ${mode === m ? 'active' : ''}`}>
                <input type="radio" name="wn-order-mode" checked={mode === m} disabled={locked} onChange={() => choose(m)} />
                <span className="spm-opt-icon"><img src={m === 'pay_now' ? scannerIcon : payLaterIcon} alt="" /></span>
                <span className="spm-opt-text">
                  <strong>{title}</strong>
                  <span>{text}</span>
                </span>
                <span className="spm-opt-price">
                  <strong>{inr(amount)}</strong>
                  {m === 'pay_now' && saving > 0 && <em>Save {inrShort(saving)}</em>}
                </span>
              </label>
            ))}
          </div>

          {mode === 'pay_now' ? (
            <>
              <section className="spm-qr">
                <div className="spm-qr-box">
                  <UpiQr text={upiLink(UPI_ID, price.total, `LAS ${service.name}`)} size={170} />
                </div>
                <strong className="spm-qr-amount">{inr(price.total)} to {UPI_ID}</strong>
                <p>{bd ? 'Sample QR for now: no real payment is collected yet.' : 'Sample QR for now: your BA confirms the payment.'}</p>
              </section>
              <button type="button" className="spm-primary" disabled={locked} onClick={go}>
                <TickIcon /> {busy ? 'Sending…' : bd ? 'Payment received' : 'I have completed the payment'}
              </button>
            </>
          ) : (
            <>
              {bd && (
                <label className="spm-consent">
                  <input type="checkbox" checked={bdConsent} disabled={locked} onChange={(e) => setBdConsent(e.target.checked)} />
                  <span>
                    <strong>Your guarantee</strong>
                    <span>I know the customer, and I stand as guarantor for this fee of {inrShort(price.total)}.</span>
                  </span>
                </label>
              )}
              <label className="spm-consent">
                <input type="checkbox" checked={customerConsent} disabled={locked} onChange={(e) => setCustomerConsent(e.target.checked)} />
                <span>
                  <strong>{bd ? "Customer's promise" : 'Your consent'}</strong>
                  <span>
                    {bd ? `The customer has promised to pay this fee of ${inrShort(price.total)}.` : `I hereby promise to pay this fee of ${inrShort(price.total)}.`}
                  </span>
                </span>
              </label>
              <p className="spm-note">
                {bd ? 'Its result stays locked until you confirm the customer has paid you.' : 'Your BA will be asked to stand guarantor.'}
              </p>
              <button type="button" className="spm-primary" disabled={locked || !consented} onClick={go}>
                {busy ? 'Processing…' : bd ? `Confirm pay later (${inrShort(price.total)})` : 'Send guarantee request to BA'}
              </button>
            </>
          )}
          {error && <div className="spm-gap"><PayError error={error} /></div>}
        </div>
      </div>
    </div>
  );
}

function PayError({ error }: { error: Error }) {
  return <Notice tone={isOutcomeUnknown(error) ? 'warning' : 'danger'}>{errorText(error)}</Notice>;
}
