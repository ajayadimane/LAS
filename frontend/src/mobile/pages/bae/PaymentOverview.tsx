import { useState, type SVGProps } from 'react';
import type { CustomerServices } from '@/api/services';
import { readCustomerPayment, readPaymentMode } from '@/lib/customerStatus';
import { amountOf, isPaid, paymentState, usePayments, type Viewer } from '@/lib/payments';
import { inr } from '@/lib/format';
import { paidMode } from '@/lib/pricing';
import { serviceArt } from '../../serviceArt';
import paymentStatusIcon from '../../images/payment_status_icon.png';
import paymentModeIcon from '../../images/payment_mode_icon.png';
import totalPaidIcon from '../../images/total_paid_icon.png';
import documentIcon from '../../images/document_icon.png';
import { Notice } from '../../ui/States';
import './PaymentOverviewSheet.css';

/*
 * "Payment Overview" card: status, mode, total paid, documents, and one row
 * per service with its amount (incl. GST), state and transaction id. Built
 * from the customer's services (same rules as the web PaymentsTable).
 */
export const formatINR = inr;

const MODE_SUB: Record<string, string> = {
  'Pay now': 'Paid instantly via UPI QR',
  'Pay later': 'From the pool, with you as guarantor',
  Mixed: 'Pay now and Pay later',
};

const ReceiptIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" />
    <path d="M9 8h6M9 11.5h6M9 15h3.5" />
  </svg>
);
const BadgeCheckIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <path d="M12 2.8l2.3 1.7 2.9-.1.9 2.7 2.3 1.7-.9 2.7.9 2.7-2.3 1.7-.9 2.7-2.9-.1L12 21.2l-2.3-1.7-2.9.1-.9-2.7-2.3-1.7.9-2.7-.9-2.7 2.3-1.7.9-2.7 2.9.1z" />
    <path d="M9 12.2l2 2 4-4.2" />
  </svg>
);
const CopyIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <rect x="8" y="8" width="12" height="13" rx="2" />
    <path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2" />
  </svg>
);
const ChevronIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);
const PaidCheck = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M7.8 12.3l2.8 2.8 5.6-5.8" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function CopyButton({ text, className = 'po-copy' }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback for http:// on phones (clipboard API needs https)
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className={`${className} ${copied ? 'copied' : ''}`} onClick={copy}>
      <CopyIcon /> {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export default function PaymentOverview({ data, viewer = 'bd', amountDue = 0, titleId = 'po-title', bare = false, collapsible = false }: {
  data: CustomerServices | undefined;
  viewer?: Viewer;
  /** Still owed on Pay later (the customer list's amount_due). */
  amountDue?: number;
  titleId?: string;
  bare?: boolean;
  collapsible?: boolean;
}) {
  const [expanded, setExpanded] = useState(!collapsible);
  const { rows, joiningFee, totalPaid, awaiting } = usePayments(data);
  const modes = new Set(rows.map((s) => readPaymentMode(s.payment_mode)).filter(Boolean));
  const modeLabel = modes.size > 1 ? 'Mixed' : ([...modes][0] ?? readPaymentMode(data?.payment_mode ?? null) ?? '–');

  const pay = readCustomerPayment({ payment_status: data?.payment_status ?? null, amount_due: amountDue });
  const status = amountDue > 0
    ? { cls: 'pending', title: 'Payment pending', sub: `${inr(amountDue)} still owed on Pay later` }
    : awaiting > 0
      ? { cls: 'waiting', title: 'Awaiting', sub: `${awaiting} service${awaiting === 1 ? '' : 's'} not settled yet` }
      : rows.length === 0
        ? { cls: 'waiting', title: 'Not due', sub: 'No services opted yet' }
        : { cls: '', title: pay.label, sub: 'All selected charges settled' };

  const withDocs = rows.filter((s) => s.opted && !s.requested);
  const uploaded = withDocs.filter((s) => s.document).length;
  const docState = uploaded === 0 ? 'none' : uploaded < withDocs.length ? 'partial' : 'all';
  const docText = {
    none: { pill: 'Not uploaded', sub: 'Pending document submission' },
    partial: { pill: 'Partly uploaded', sub: `${uploaded} of ${withDocs.length} services have documents` },
    all: { pill: 'Uploaded', sub: `${uploaded} of ${withDocs.length} services have documents` },
  }[docState];

  return (
    <section className={`po-card ${bare ? 'bare' : ''}`}>
      {collapsible ? (
        <button
          type="button"
          className="po-head po-toggle"
          aria-expanded={expanded}
          aria-controls={`${titleId}-body`}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="po-head-icon"><ReceiptIcon /></span>
          <span className="po-toggle-text">
            <h2 id={titleId}>Payment Overview</h2>
            <p>{expanded ? 'View payment status, transaction details and service-wise payment history.' : `${modeLabel} · ${inr(totalPaid)} paid`}</p>
          </span>
          <ChevronIcon className={`po-chevron ${expanded ? 'open' : ''}`} />
        </button>
      ) : (
        <div className="po-head">
          <span className="po-head-icon"><ReceiptIcon /></span>
          <div>
            <h2 id={titleId}>Payment Overview</h2>
            <p>View payment status, transaction details and service-wise payment history.</p>
          </div>
        </div>
      )}

      {expanded && (
      <div id={`${titleId}-body`}>
      <div className="po-divider" />

      {!data ? (
        <p style={{ padding: 16, fontSize: 13, color: '#6b7280' }}>Loading payments…</p>
      ) : (
      <>
      <div className="po-tiles">
        <div className={`po-tile t-status ${status.cls}`}>
          <div className="po-tile-top">
            <span>Payment Status</span>
            <img src={paymentStatusIcon} alt="" />
          </div>
          <strong>{status.title}</strong>
          <p>{status.sub}</p>
        </div>

        <div className="po-tile t-mode">
          <div className="po-tile-top">
            <span>Payment Mode</span>
            <img src={paymentModeIcon} alt="" />
          </div>
          <strong className="po-mode-value">{modeLabel}</strong>
          <p>{MODE_SUB[modeLabel] ?? ' '}</p>
        </div>

        <div className="po-tile t-total">
          <div className="po-tile-top">
            <span>Total Paid</span>
            <img src={totalPaidIcon} alt="" />
          </div>
          <strong>{inr(totalPaid)}</strong>
          <p>{joiningFee !== null ? 'Includes one-time joining fee' : 'Incl. GST'}</p>
        </div>

        <div className={`po-tile t-docs ${docState}`}>
          <div className="po-tile-top">
            <span>Documents</span>
            <img src={documentIcon} alt="" />
          </div>
          <span className="po-docs-pill">{docText.pill}</span>
          <p>{docText.sub}</p>
        </div>
      </div>

      <div className="po-list-head">
        <h3>Payment details by service</h3>
        <span>{rows.length + (joiningFee !== null ? 1 : 0)} items</span>
      </div>

      <div className="po-items">
        {rows.length === 0 && <p style={{ fontSize: 13, color: '#6b7280' }}>No payments yet.</p>}
        {rows.map((s) => {
          const state = paymentState(s, viewer);
          const price = s.prices[paidMode(s.payment_mode)];
          return (
            <div key={s.code} className="po-item">
              <div className="po-item-top">
                <img src={serviceArt(s.code).icon} alt="" className="po-item-icon" />
                <div className="po-item-text">
                  <h4>{s.name}</h4>
                  <p>{readPaymentMode(s.payment_mode) ?? '–'} · {inr(s.fee)}{price.discount > 0 ? ' − discount' : ''} + GST</p>
                </div>
                <div className="po-item-right">
                  <strong>{inr(amountOf(s))}</strong>
                  <span className={`po-paid ${isPaid(s) ? '' : state.tone}`}><PaidCheck /> {state.label}</span>
                </div>
              </div>
              <div className="po-item-foot">
                <div>
                  <span className="po-label">Transaction ID</span>
                  <span className="po-txn">{s.transaction_id || '–'}</span>
                </div>
                {s.transaction_id && <CopyButton text={s.transaction_id} />}
              </div>
            </div>
          );
        })}

        {joiningFee !== null && (
          <div className="po-item">
            <div className="po-item-top">
              <span className="po-item-icon po-fee-icon"><BadgeCheckIcon /></span>
              <div className="po-item-text">
                <h4>Joining fee</h4>
                <p>One-time, charged with the first payment</p>
              </div>
              <div className="po-item-right">
                <strong>{inr(joiningFee)}</strong>
                <span className="po-paid"><PaidCheck /> Paid</span>
              </div>
            </div>
            <div className="po-item-foot po-fee-foot">
              <div>
                <span className="po-label">Payment mode</span>
                <span className="po-dash">—</span>
              </div>
              <div className="po-right">
                <span className="po-label">Transaction ID</span>
                <span className="po-dash">—</span>
              </div>
            </div>
          </div>
        )}
      </div>
      {data.payment_in_progress && (
        <div className="po-note"><Notice tone="warning">A payment is being confirmed. Its status will update once it is done.</Notice></div>
      )}
      </>
      )}
      </div>
      )}
    </section>
  );
}
