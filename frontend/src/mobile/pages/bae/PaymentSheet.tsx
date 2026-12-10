import { useEffect, useState, type SVGProps } from 'react';
import { ApiError } from '@/api/client';
import {
  isOutcomeUnknown, useCatalog, usePayment,
  type CatalogService, type PaymentChoice, type PaymentResponse, type ServiceDetails,
} from '@/api/services';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { inr } from '@/lib/format';
import { paymentReference } from '@/lib/payments';
import { gstText, quoteFor } from '@/lib/pricing';
import { detailsComplete, detailsPayload } from '@/lib/serviceDetails';
import { CloseIcon, LockIcon, WarningIcon, ArrowRightIcon } from '../../components/Icons';
import { Notice } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import { useSheet } from '../../ui/useSheet';
import scannerIcon from '../../images/scanner_icon.png';
import payLaterIcon from '../../images/pay_later_icon.png';
import './PaymentSheet.css';

function ReceiptIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
      <path d="M9 8h6M9 11.5h6M9 15h3.5" />
    </svg>
  );
}

/**
 * The BA takes a payment for chosen services (same rules as the web
 * ChooseAndPay): every line priced by the middleware, joining fee on the
 * first payment only. Pay now = sample UPI QR, the BA confirms receipt.
 * Pay later = both consents, the pool pays now. Joining fee now (first
 * payment only) = joining fee by QR, services from the pool. Never retried;
 * an unknown outcome locks the sheet and shows the reference.
 */
export default function PaymentSheet({ open, onClose, bdId, personId, services, firstPayment, details, onPaid }: {
  open: boolean;
  onClose: () => void;
  bdId: string;
  personId: string;
  /** The chosen in-house services (external ones are paid on the partner portal). */
  services: CatalogService[];
  firstPayment: boolean;
  details: ServiceDetails;
  onPaid: (res: PaymentResponse) => void;
}) {
  const toast = useMToast();
  const catalog = useCatalog().data;
  const pay = usePayment(bdId, personId);
  const [mode, setMode] = useState<PaymentChoice | null>(null);
  const [bdConsent, setBdConsent] = useState(false);
  const [customerConsent, setCustomerConsent] = useState(false);
  const unknown = isOutcomeUnknown(pay.error);
  const busy = pay.isPending || unknown;
  // Closing must not hide an unknown outcome: the BA has to see the reference.
  const close = () => { if (!pay.isPending) onClose(); };
  useSheet(open, close);

  useEffect(() => {
    if (open && !unknown) {
      setMode(null);
      setBdConsent(false);
      setCustomerConsent(false);
      pay.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || !catalog) return null;

  const joining = firstPayment ? catalog.joining_fee_prices : null;
  const quote = (m: PaymentChoice) => quoteFor(services, joining, m);
  const current = quote(mode ?? 'pay_later');
  const nowTotal = quote('pay_now').total;
  const laterTotal = quote('pay_later').total;
  const split = quote('joining_now');
  const saving = laterTotal - nowTotal;
  const detailsDone = detailsComplete(services, details);
  const consented = bdConsent && customerConsent;

  const submit = () =>
    pay.mutate(
      {
        services: services.map((s) => s.code),
        mode: mode!,
        bd_consent: bdConsent,
        customer_consent: customerConsent,
        details: detailsPayload(services, details),
      },
      {
        onSuccess: (res) => {
          if (res.status_recorded) {
            toast.success(
              res.mode === 'joining_now'
                ? `Joining fee ${inr(res.paid_now)} recorded; ${inr(res.paid_later)} paid from the pool`
                : `${inr(res.amount)} ${res.mode === 'pay_now' ? 'payment recorded' : 'paid from the pool'}`,
            );
          } else {
            toast.warning('Payment made, but not recorded on the customer.', 'Contact support; do not pay again.');
          }
          onPaid(res);
        },
      },
    );

  const methods: { id: PaymentChoice; title: string; desc: string; icon: string; amount: number }[] = [
    {
      id: 'pay_now', title: 'Pay now', icon: scannerIcon, amount: nowTotal,
      desc: saving > 0 ? 'Customer pays by UPI QR today, at the discounted price.' : 'Customer scans a UPI QR and pays.',
    },
    {
      id: 'pay_later', title: 'Pay later', icon: payLaterIcon, amount: laterTotal,
      desc: 'LAS pays from the pool now; the customer repays the full amount later.',
    },
    ...(firstPayment ? [{
      id: 'joining_now' as const, title: 'Joining fee now, services later', icon: scannerIcon, amount: split.now,
      desc: `Customer pays the ${inr(split.now)} joining fee by UPI QR today; LAS pays the services from the pool.`,
    }] : []),
  ];

  const consents = (amount: number, joiningPaid: boolean) => (
    <>
      <label className="pl-check">
        <input type="checkbox" checked={bdConsent} disabled={busy} onChange={(e) => setBdConsent(e.target.checked)} />
        <span>I know the customer, and I stand as guarantor for their service fee{joiningPaid ? 's' : ''} of {inr(amount)}.</span>
      </label>
      <label className="pl-check">
        <input type="checkbox" checked={customerConsent} disabled={busy} onChange={(e) => setCustomerConsent(e.target.checked)} />
        <span>
          {joiningPaid ? 'The customer has paid the joining fee and promised' : 'The customer has promised'} to pay these
          service charges of {inr(amount)}.
        </span>
      </label>
    </>
  );

  return (
    <div className="pay-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="pay-sheet" role="dialog" aria-modal="true" aria-labelledby="pay-title">
        <div className="pay-sheet-top">
          <span className="pay-handle" />
          <button type="button" className="pay-close" aria-label="Close" onClick={close} disabled={pay.isPending}>
            <CloseIcon />
          </button>
        </div>

        <div className="pay-scroll">
          <section className="pay-card">
            <div className="pay-card-head">
              <h2 id="pay-title"><ReceiptIcon className="pay-title-icon" /> Payment Summary</h2>
              <span className="pay-secure"><LockIcon width="11" height="11" /> Secure</span>
            </div>
            <ul className="pay-lines">
              {current.lines.map((l) => (
                <li key={l.key}>
                  <span>{l.label}</span>
                  <span>{inr(l.price.total)}</span>
                  <span className="pay-line-sub">
                    {inr(l.price.fee)}{l.price.discount > 0 ? ` − ${inr(l.price.discount)} discount` : ''} + {gstText(catalog.pricing)} {inr(l.price.gst)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="pay-total">
              <span>{mode ? 'Total amount' : 'Total (Pay later price)'}</span>
              <strong>{inr(current.total)}</strong>
            </div>
            {mode === 'joining_now' && (
              <div className="pay-split">
                <div>Now, by UPI QR<b>{inr(current.now)}</b></div>
                <div>Later, from the pool<b>{inr(current.later)}</b></div>
              </div>
            )}
            {mode !== 'pay_now' && saving > 0 && <p className="pay-saving">Pay now saves the customer {inr(saving)}.</p>}
            {!firstPayment && <p className="pay-line-sub" style={{ marginTop: 8 }}>The joining fee has already been paid.</p>}
          </section>

          <section className="pay-card">
            <h3 className="pay-question">How will the customer pay?</h3>
            <div className="pay-methods" role="radiogroup" aria-label="Payment method">
              {methods.map((m) => (
                <label key={m.id} className={`pay-method ${mode === m.id ? 'selected' : ''}`}>
                  <input type="radio" name="payment-method" className="pay-radio" checked={mode === m.id}
                    disabled={busy} onChange={() => setMode(m.id)} />
                  <img src={m.icon} alt="" className="pay-method-icon" />
                  <span className="pay-method-text">
                    <strong>{m.title}</strong>
                    <span>{m.desc}</span>
                  </span>
                  <span className="pay-method-amt">{inr(m.amount)}</span>
                </label>
              ))}
            </div>

            {!detailsDone && (
              <p className="pay-warning"><WarningIcon className="pay-warning-icon" /> Fill in the service details first (on the service card).</p>
            )}

            {mode === 'pay_now' && (
              <div className="pay-qr">
                <UpiQr text={upiLink(UPI_ID, current.total, `LAS services ${personId}`)} size={180} />
                <strong>{inr(current.total)}</strong>
                <p>Ask the customer to scan with any UPI app. Pay to {UPI_ID}</p>
                <p>Sample QR for now: no real payment is collected yet.</p>
              </div>
            )}

            {mode === 'joining_now' && (
              <>
                <div className="pay-qr">
                  <p className="pay-step">Step 1 · Joining fee now</p>
                  <UpiQr text={upiLink(UPI_ID, current.now, `LAS joining fee ${personId}`)} size={160} />
                  <strong>{inr(current.now)}</strong>
                  <p>Sample QR for now: no real payment is collected yet.</p>
                </div>
                <div className="pl-box">
                  <p className="pay-step" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#6b7280' }}>Step 2 · Services later</p>
                  {consents(current.later, true)}
                  <button type="button" className="pl-confirm" disabled={busy || !consented || !detailsDone} onClick={submit}>
                    {pay.isPending ? 'Processing payment…' : `Joining fee received · confirm (${inr(current.later)} later)`}
                  </button>
                </div>
              </>
            )}

            {mode === 'pay_later' && (
              <div className="pl-box">
                {consents(current.total, false)}
                <button type="button" className="pl-confirm" disabled={busy || !consented || !detailsDone} onClick={submit}>
                  {pay.isPending ? 'Processing payment…' : `Confirm pay later (${inr(current.total)})`}
                </button>
              </div>
            )}

            {!mode && (
              <p className="pay-warning">
                <WarningIcon className="pay-warning-icon" />
                Choose how the customer will pay to continue.
              </p>
            )}

            {pay.isError && (
              <div className="pay-error">
                <Notice tone={unknown ? 'warning' : 'danger'}>
                  {pay.error.message}
                  {pay.error instanceof ApiError && unknown && paymentReference(pay.error.body) && (
                    <><br /><code>Reference: {paymentReference(pay.error.body)}</code></>
                  )}
                </Notice>
              </div>
            )}
          </section>
        </div>

        {mode === 'pay_now' && (
          <div className="pay-footer">
            <button type="button" className="pay-confirm" disabled={busy || !detailsDone} onClick={submit}>
              {pay.isPending ? 'Recording…' : 'Customer has paid · Record payment'}
              <ArrowRightIcon width="16" height="16" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
