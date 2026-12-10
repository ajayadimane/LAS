import { useState, type SVGProps } from 'react';
import { useRequestServices } from '@/api/customer';
import { useCatalog, type CatalogService, type PaymentChoice, type ServiceDetails } from '@/api/services';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { inr, inrShort } from '@/lib/format';
import { discountText, gstText, quoteFor, sumPrices } from '@/lib/pricing';
import { detailsComplete, detailsPayload } from '@/lib/serviceDetails';
import { CloseIcon } from '../../components/Icons';
import { DetailsFields } from '../../components/DetailsFields';
import { Notice, errorText } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import { useSheet } from '../../ui/useSheet';
import scannerIcon from '../../images/scanner_icon.png';
import payLaterIcon from '../../images/pay_later_icon.png';
import './ServicePayModal.css';

const TickIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

/**
 * The customer opts into one service (same rules as the web NewServiceDialog):
 * every line priced by the middleware, the joining fee on the first payment
 * only. Pay now = UPI QR, the BA confirms receipt; Pay later = the customer's
 * promise, the BA stands guarantor; Joining fee now (first payment only) =
 * joining fee by QR, services later with the BA as guarantor. Nothing is
 * charged until the BA acts. Never retried.
 */
export default function ServicePayModal({ service, firstPayment, bdId, onClose }: {
  /** The service being opted into; null = closed. */
  service: CatalogService | null;
  firstPayment: boolean;
  bdId: string | null;
  onClose: () => void;
}) {
  const open = service !== null;
  const request = useRequestServices();
  const close = () => {
    if (request.isPending) return;
    request.reset();
    onClose();
  };
  useSheet(open, close);
  if (!service) return null;
  // Keyed on the service, so the form starts afresh for each one.
  return <PayForm key={service.code} service={service} firstPayment={firstPayment} bdId={bdId} request={request} onClose={close} />;
}

function PayForm({ service, firstPayment, bdId, request, onClose }: {
  service: CatalogService;
  firstPayment: boolean;
  bdId: string | null;
  request: ReturnType<typeof useRequestServices>;
  onClose: () => void;
}) {
  const toast = useMToast();
  const catalog = useCatalog().data;
  const [mode, setMode] = useState<PaymentChoice>('pay_now');
  const [consent, setConsent] = useState(false);
  const [details, setDetails] = useState<ServiceDetails>({});

  const joining = firstPayment && catalog ? catalog.joining_fee_prices : null;
  const quote = (m: PaymentChoice) => quoteFor([service], joining, m);
  const current = quote(mode);
  const nowTotal = quote('pay_now').total;
  const laterTotal = quote('pay_later').total;
  const split = quote('joining_now');
  const saving = laterTotal - nowTotal;
  const sums = sumPrices(current.lines.map((l) => l.price));
  const detailsDone = detailsComplete([service], details);
  const busy = request.isPending;
  const yourBd = bdId ? `Your BA (ID ${bdId})` : 'Your BA';
  const off = catalog ? discountText(catalog.pricing) : null;

  const choose = (m: PaymentChoice) => {
    setMode(m);
    setConsent(false);
  };

  const send = () =>
    request.mutate(
      {
        services: [service.code],
        mode,
        customer_consent: mode !== 'pay_now' && consent,
        details: detailsPayload([service], details),
      },
      {
        onSuccess: (res) => {
          toast.success(
            res.awaiting_bd
              ? mode === 'joining_now'
                ? 'Request sent to your BA. Upload opens once they confirm your joining fee and stand guarantor.'
                : mode === 'pay_later'
                  ? 'Request sent to your BA. Upload opens once they stand guarantor.'
                  : 'Payment sent to your BA to confirm. Upload opens once they do.'
              : `Payment received. You can now upload documents for ${service.name}.`,
          );
          request.reset();
          onClose();
        },
      },
    );

  const options: { id: PaymentChoice; title: string; text: string; icon: string; amount: number; tag?: string }[] = [
    {
      id: 'pay_now', title: 'Pay now', icon: scannerIcon, amount: nowTotal,
      text: saving > 0 ? 'Pay by UPI QR, at the discounted price.' : 'Pay by UPI QR.',
      tag: saving > 0 ? `Save ${inrShort(saving)}` : undefined,
    },
    { id: 'pay_later', title: 'Pay later', icon: payLaterIcon, amount: laterTotal, text: 'Your BA stands guarantor; full amount.' },
    ...(firstPayment
      ? [{
          id: 'joining_now' as const, title: 'Joining fee now', icon: scannerIcon, amount: split.now,
          text: 'Services later, your BA stands guarantor.', tag: 'now',
        }]
      : []),
  ];

  return (
    <div className="spm-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="spm-modal" role="dialog" aria-modal="true" aria-labelledby="spm-title">
        <div className="spm-head">
          <h2 id="spm-title">{service.name}</h2>
          <button type="button" className="spm-close" aria-label="Close" onClick={onClose} disabled={busy}>
            <CloseIcon width="20" height="20" />
          </button>
        </div>

        <div className="spm-scroll">
          {/* Price breakdown, line by line as the middleware prices it */}
          <section className="spm-bill">
            {current.lines.map((l) => (
              <div key={l.key} className="spm-bill-row main">
                <span>
                  {l.label}
                  {'note' in l && l.note && <small>{l.note}</small>}
                </span>
                <span>{inr(l.price.fee)}</span>
              </div>
            ))}
            <div className="spm-bill-sep" />
            <div className="spm-bill-row"><span>Subtotal</span><span>{inr(sums.fee)}</span></div>
            {sums.discount > 0 && (
              <div className="spm-bill-row discount">
                <span><TickIcon width="15" height="15" /> Pay now discount{off ? ` (${off})` : ''}</span>
                <span>– {inr(sums.discount)}</span>
              </div>
            )}
            <div className="spm-bill-row">
              <span>{catalog ? gstText(catalog.pricing) : 'GST'}</span>
              <span>+ {inr(sums.gst)}</span>
            </div>
            <div className="spm-payable">
              <span>
                <strong>Total payable</strong>
                <small>
                  {mode === 'pay_now' ? 'Pay now price, incl. GST' : mode === 'pay_later' ? 'Pay later price, incl. GST' : 'Incl. GST'}
                </small>
              </span>
              <b>{inr(current.total)}</b>
            </div>
            {mode === 'joining_now' && (
              <div className="spm-split">
                <div>Now, by UPI QR<b>{inr(current.now)}</b></div>
                <div>Later, BA stands guarantor<b>{inr(current.later)}</b></div>
              </div>
            )}
            {!firstPayment && <p className="spm-note">The joining fee has already been paid.</p>}
          </section>

          {service.details.length > 0 && (
            <section className="spm-details">
              <DetailsFields service={service} values={details} onChange={setDetails} disabled={busy} />
            </section>
          )}

          {/* Method */}
          <div className="spm-options" role="radiogroup" aria-label="Payment method">
            {options.map((o) => (
              <label key={o.id} className={`spm-option ${mode === o.id ? 'active' : ''}`}>
                <input type="radio" name="spm-method" checked={mode === o.id} disabled={busy} onChange={() => choose(o.id)} />
                <span className="spm-opt-icon"><img src={o.icon} alt="" /></span>
                <span className="spm-opt-text">
                  <strong>{o.title}</strong>
                  <span>{o.text}</span>
                </span>
                <span className="spm-opt-price">
                  <strong>{inr(o.amount)}</strong>
                  {o.tag && <em>{o.tag}</em>}
                </span>
              </label>
            ))}
          </div>

          {!detailsDone && (
            <div className="spm-gap"><Notice tone="warning">Fill in the details above to continue.</Notice></div>
          )}

          {mode === 'pay_now' && (
            <>
              <section className="spm-qr">
                <div className="spm-qr-box">
                  <UpiQr text={upiLink(UPI_ID, current.total, `LAS ${service.name}`)} size={180} />
                </div>
                <strong className="spm-qr-amount">{inr(current.total)}</strong>
                <p>Scan with any UPI app. Pay to {UPI_ID}</p>
                <p>Sample QR for now: your BA confirms the payment.</p>
              </section>
              <button type="button" className="spm-primary" disabled={busy || !detailsDone} onClick={send}>
                <TickIcon /> {busy ? 'Sending…' : 'I have completed the payment'}
              </button>
            </>
          )}

          {mode === 'joining_now' && (
            <>
              <section className="spm-qr">
                <p className="spm-step">Pay the joining fee now</p>
                <div className="spm-qr-box">
                  <UpiQr text={upiLink(UPI_ID, current.now, 'LAS joining fee')} size={170} />
                </div>
                <strong className="spm-qr-amount">{inr(current.now)}</strong>
                <p>Scan with any UPI app. Pay to {UPI_ID}</p>
                <p>Sample QR for now: your BA confirms the payment.</p>
              </section>
              <label className="spm-consent">
                <input type="checkbox" checked={consent} disabled={busy} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  <strong>Your consent</strong>
                  <span>I have paid the joining fee, and I promise to pay the service charges of {inrShort(current.later)} later.</span>
                </span>
              </label>
              <p className="spm-note">
                {yourBd} will confirm your joining fee and stand guarantor for the service charges. You can upload documents once they do.
              </p>
              <button type="button" className="spm-primary" disabled={busy || !consent || !detailsDone} onClick={send}>
                {busy ? 'Sending…' : 'I have paid the joining fee · send to BA'}
              </button>
            </>
          )}

          {mode === 'pay_later' && (
            <>
              <label className="spm-consent">
                <input type="checkbox" checked={consent} disabled={busy} onChange={(e) => setConsent(e.target.checked)} />
                <span>
                  <strong>Your consent</strong>
                  <span>I hereby promise to pay these service charges of {inrShort(current.total)}.</span>
                </span>
              </label>
              <p className="spm-note">
                {yourBd} will be asked to stand guarantor. You can upload documents once they confirm.
              </p>
              <button type="button" className="spm-primary" disabled={busy || !consent || !detailsDone} onClick={send}>
                {busy ? 'Sending…' : 'Send guarantee request to BA'}
              </button>
            </>
          )}

          {request.isError && (
            <div className="spm-gap"><Notice tone="danger">{errorText(request.error)}</Notice></div>
          )}
        </div>
      </div>
    </div>
  );
}
