import { useState } from 'react';
import { useConfirmCustomerPaid, type Dues } from '@/api/services';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { inr } from '@/lib/format';
import { Notice } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import './CustomerPage.css';

/**
 * Money the customer still owes on Pay later (the pool paid with the BA as
 * guarantor). Says what, why, and how to clear it: collect it (QR), then
 * confirm. Confirming records the receipt only; no money moves.
 */
export default function PaymentDue({ bdId, personId, name, dues, reportsLocked }: {
  bdId: string; personId: string; name: string; dues: Dues; reportsLocked: boolean;
}) {
  const toast = useMToast();
  const confirm = useConfirmCustomerPaid(bdId, personId);
  const [qr, setQr] = useState(false);
  const [asking, setAsking] = useState(false);
  if (dues.total <= 0) return null;

  return (
    <section className="cp-due" id="payment-due" aria-labelledby="cp-due-title">
      <div className="cp-due-head">
        <span className="cp-due-icon">₹</span>
        <div>
          <span id="cp-due-title">Payment pending</span>
          <strong>{inr(dues.total)}</strong>
        </div>
      </div>
      <p className="cp-due-why">
        The customer chose <b>Pay later</b>. You stood as guarantor, so the service started right away.
        {' '}Collect this amount from the customer.{reportsLocked && ' Their report stays locked until you confirm it.'}
      </p>
      <ul className="cp-due-lines">
        {dues.dues.map((d) => <li key={d.code}><span>{d.name}</span><b>{inr(d.amount)}</b></li>)}
      </ul>
      <ol className="cp-due-steps">
        <li>Collect {inr(dues.total)} (the customer can scan the QR).</li>
        <li>Tap <b>Customer has paid</b> once it has arrived.</li>
      </ol>

      {qr && (
        <div className="cp-due-qr">
          <UpiQr text={upiLink(UPI_ID, dues.total, 'LAS service fee')} size={170} />
          <span>Scan with any UPI app · {inr(dues.total)} to {UPI_ID}</span>
        </div>
      )}

      {asking ? (
        <div className="cp-confirm" role="alertdialog" aria-label="Confirm payment">
          <p>Did you receive <b>{inr(dues.total)}</b> from {name}?</p>
          <div>
            <button type="button" className="yes" disabled={confirm.isPending}
              onClick={() => confirm.mutate(undefined, {
                onSuccess: () => { setAsking(false); toast.success('Payment recorded', reportsLocked ? 'The report is now unlocked.' : undefined); },
              })}>
              {confirm.isPending ? 'Saving…' : 'Yes, received'}
            </button>
            <button type="button" className="no" disabled={confirm.isPending} onClick={() => setAsking(false)}>Not yet</button>
          </div>
        </div>
      ) : (
        <div className="cp-due-actions">
          <button type="button" className="qr" onClick={() => setQr((v) => !v)}>{qr ? 'Hide QR' : 'Show QR'}</button>
          <button type="button" className="paid" onClick={() => setAsking(true)}>Customer has paid</button>
        </div>
      )}
      {confirm.isError && <div style={{ marginTop: 10 }}><Notice tone="danger">{confirm.error.message}</Notice></div>}
    </section>
  );
}
