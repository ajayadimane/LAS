import { useState } from 'react';
import {
  documentPath, dueCode, isOutcomeUnknown, mainServices, useAuthorize, useCustomerDues, useDecline,
  type CustomerService, type CustomerServices,
} from '@/api/services';
import { JOINING_NOW_LABEL, isGuaranteed, readPaymentMode, readPaymentStatus } from '@/lib/customerStatus';
import { inr, inrShort } from '@/lib/format';
import { amountOf } from '@/lib/payments';
import { paidMode } from '@/lib/pricing';
import { isRejected, statusKey } from '@/lib/serviceProgress';
import FollowUps from '../../components/FollowUps';
import { DocViewer } from '../../ui/DocViewer';
import { Notice } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import './CustomerPage.css';
import { ServiceIcon } from '../../ui/ServiceIcon';

type Mark = 'done' | 'now' | 'bad' | 'todo';
const ICON: Record<Mark, string> = { done: '✓', now: '•', bad: '!', todo: '' };

/**
 * One service as the BA needs it, in three plain steps: paid, document, report.
 * Analysed services (DPR Analysis) end in a report; the others in approval.
 */
function stages(s: CustomerService, due: number) {
  const st = statusKey(s.status);
  const pay = readPaymentStatus(s.payment_status).bucket;
  const settled = pay === 'paid';
  // Pay later still owed: the service runs (the pool paid) but the customer has not paid the BA.
  const paid: Mark = settled && due <= 0 ? 'done' : 'now';
  const doc: Mark = !settled ? 'todo' : isRejected(s) ? 'bad' : s.document ? 'done' : 'now';
  const final = s.analysed ? 'Report' : 'Approval';
  const end: Mark = st === 'REPORT_READY' || (!s.analysed && st === 'APPROVED') ? 'done'
    : doc === 'done' ? 'now' : 'todo';
  const steps: Array<[string, Mark]> = [
    [paid === 'done' ? 'Paid' : settled ? 'Payment due' : 'Payment', paid],
    [isRejected(s) ? 'Rejected' : 'Document', doc],
    [final, end],
  ];
  let text: string;
  if (!settled) text = 'Payment is being confirmed.';
  else if (isRejected(s)) text = 'Document rejected. Upload a corrected one.';
  else if (!s.document) text = 'Waiting for the document.';
  else if (st === 'REPORT_READY') text = 'Report is ready.';
  else if (st === 'APPROVED') text = s.analysed ? 'Approved. Analysis in progress.' : 'Approved. All done.';
  else text = s.analysed ? 'Document received. Report on its way.' : 'Document received. Under review.';
  return { steps, text };
}

function ServiceCard({ bdId, personId, service, due, onUpload, onReport }: {
  bdId: string; personId: string; service: CustomerService; due: number;
  onUpload: () => void; onReport: () => void;
}) {
  const [viewing, setViewing] = useState(false);
  const mode = readPaymentMode(service.payment_mode);
  const { steps, text } = stages(service, due);
  const pay = readPaymentStatus(service.payment_status).bucket;
  const chip = due > 0 ? { cls: 'due', text: `Payment pending · ${inrShort(due)}` }
    : pay === 'paid' ? { cls: 'paid', text: `✓ Paid${mode ? ` · ${mode}` : ''}` }
    : { cls: 'wait', text: 'Payment processing' };
  const needsDoc = service.can_upload && (!service.document || isRejected(service));
  const hasReport = service.analysed && !!service.document;

  const st = statusKey(service.status);
  const edge = due > 0 ? 'red' : needsDoc ? 'amber'
    : st === 'REPORT_READY' || (!service.analysed && st === 'APPROVED') ? 'green' : 'blue';

  return (
    <article className={`cp-svc edge-${edge}`}>
      <div className="cp-svc-top">
        <ServiceIcon code={service.code} />
        <div className="cp-svc-name">
          <h3>{service.name}</h3>
          <p><b>{inrShort(amountOf(service))}</b> incl. GST</p>
          <span className={`cp-chip ${chip.cls}`}>{chip.text}</span>
        </div>
      </div>
      <ol className="cp-track" aria-label="Progress">
        {steps.map(([label, mark]) => (
          <li key={label} className={mark}><i>{ICON[mark]}</i>{label}</li>
        ))}
      </ol>
      <div className="cp-svc-foot">
        <p>{text}</p>
        {needsDoc ? (
          <button type="button" className="cp-action" onClick={onUpload}>Upload</button>
        ) : hasReport ? (
          <button type="button" className="cp-action ghost" onClick={onReport}>View report</button>
        ) : service.document ? (
          <button type="button" className="cp-action ghost" onClick={() => setViewing(true)}>View document</button>
        ) : null}
      </div>
      {service.document && (
        <DocViewer path={viewing ? documentPath(bdId, personId, service.code) : null} name={service.document.name}
          onClose={() => setViewing(false)} />
      )}
    </article>
  );
}

/** A service the customer asked for: Pay later / joining fee now = the BA stands guarantor; Pay now = the BA confirms the QR payment. */
function RequestCard({ bdId, personId, service }: { bdId: string; personId: string; service: CustomerService }) {
  const toast = useMToast();
  const authorize = useAuthorize(bdId, personId);
  const decline = useDecline(bdId, personId);
  const [guarantee, setGuarantee] = useState(false);
  const later = isGuaranteed(service.payment_mode);
  const joiningNow = readPaymentMode(service.payment_mode) === JOINING_NOW_LABEL;
  const price = service.prices[paidMode(service.payment_mode)].total;
  const busy = authorize.isPending || decline.isPending || isOutcomeUnknown(authorize.error);

  return (
    <article className="cp-req">
      <div className="cp-svc-top">
        <ServiceIcon code={service.code} />
        <div className="cp-svc-name">
          <h3>{service.name}</h3>
          <p><b>{inrShort(price)}</b> · {joiningNow ? 'Joining fee now' : later ? 'Pay later' : 'Pay now'}</p>
        </div>
      </div>
      <p className="cp-req-note">
        {joiningNow ? 'The customer pays the joining fee by QR now; the service fee comes from the pool once you approve.'
          : later ? 'The customer asked to pay later. Approve to stand as their guarantor.'
          : 'The customer chose to pay now. Approve once their QR payment has arrived.'}
      </p>
      {later && (
        <label>
          <input type="checkbox" checked={guarantee} disabled={busy} onChange={(e) => setGuarantee(e.target.checked)} />
          <span>I know this customer and stand guarantor for {inr(price)}.</span>
        </label>
      )}
      <div className="cp-req-actions">
        <button type="button" className="yes" disabled={busy || (later && !guarantee)}
          onClick={() => authorize.mutate({ code: service.code, bdConsent: later && guarantee },
            { onSuccess: (res) => toast.success(`${service.name} approved`, inr(res.amount)) })}>
          {authorize.isPending ? 'Approving…' : later ? 'Approve' : 'Payment received'}
        </button>
        <button type="button" className="no" disabled={busy}
          onClick={() => decline.mutate(service.code, { onSuccess: () => toast.info(`${service.name} declined`) })}>
          {decline.isPending ? '…' : 'Decline'}
        </button>
      </div>
      {(authorize.isError || decline.isError) && (
        <div style={{ marginTop: 10 }}>
          <Notice tone={isOutcomeUnknown(authorize.error) ? 'warning' : 'danger'}>{(authorize.error ?? decline.error)?.message}</Notice>
        </div>
      )}
    </article>
  );
}

/** The customer's services on the BA side: requests first, then one simple card per service, then report follow-ups. */
export default function ServiceList({ bdId, personId, data, onUpload, onReport }: {
  bdId: string; personId: string; data: CustomerServices; onUpload: () => void; onReport: () => void;
}) {
  const dues = useCustomerDues(bdId, personId);
  const owed = (code: string) => dues.data?.dues.find((d) => d.code === code)?.amount ?? 0;

  const own = mainServices(data.services);
  const requests = own.filter((s) => s.requested);
  const opted = own.filter((s) => s.opted && !s.requested);

  return (
    <>
      {requests.length > 0 && <h2 className="cp-section-title">Needs your approval</h2>}
      {requests.map((s) => <RequestCard key={s.code} bdId={bdId} personId={personId} service={s} />)}
      {opted.length > 0 && <h2 className="cp-section-title">Services</h2>}
      {opted.length === 0 && requests.length === 0 && <p className="cp-empty">No services yet. Add one below.</p>}
      {opted.map((s) => (
        <ServiceCard key={s.code} bdId={bdId} personId={personId} service={s} due={owed(dueCode(s))} onUpload={onUpload} onReport={onReport} />
      ))}
      <FollowUps scope={{ viewer: 'bd', bdId, personId }} services={data.services} />
    </>
  );
}
