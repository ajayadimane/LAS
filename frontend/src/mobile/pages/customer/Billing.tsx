import type { SVGProps } from 'react';
import { useMyDues, useMyServices } from '@/api/customer';
import { readPaymentMode } from '@/lib/customerStatus';
import { inr } from '@/lib/format';
import { amountOf, paymentState, usePayments } from '@/lib/payments';
import { paidMode } from '@/lib/pricing';
import { payLabel } from '@/lib/serviceProgress';
import CustomerBottomNav from '../../components/CustomerBottomNav';
import { CopyButton } from '../bae/PaymentOverview';
import { ErrorState, Loading, Notice } from '../../ui/States';
import { toneClass } from './ServiceDetailsSheet';
import './Billing.css';
import { ServiceIcon } from '../../ui/ServiceIcon';

const CheckCircle = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12.3l2.7 2.7L16 9.7" />
  </svg>
);

/**
 * The customer's Billing & invoices: the same per-service payments as the web
 * PaymentsTable (lib/payments), as cards. The joining fee was charged with the
 * first payment; which payment that was is not recorded, so it is its own row.
 */
export default function Billing() {
  const query = useMyServices();
  const dues = useMyDues();
  const { rows, joiningFee, totalPaid, payLater, awaiting } = usePayments(query.data);
  const owed = dues.data?.total ?? 0;
  const stat = (v: string | number) => (query.isPending ? '–' : v);

  return (
    <div className="bl-page">
      <main className="bl-body">
        <h1 className="bl-title">Billing &amp; invoices</h1>
        <p className="bl-sub">Payment details for each of your services.</p>

        <div className="bl-stats">
          <div className="bl-stat white wide">
            <span>Total paid, incl. GST</span>
            <strong>{stat(inr(totalPaid))}</strong>
          </div>
          <div className="bl-stat peach">
            <span>Paid through Pay later</span>
            <strong>{stat(payLater)}</strong>
          </div>
          <div className="bl-stat sky">
            <span>Awaiting payment</span>
            <strong>{stat(awaiting)}</strong>
          </div>
        </div>

        {owed > 0 && (
          <div className="bl-due">
            <Notice tone="warning">
              <b>{inr(owed)} still due.</b> Your BA paid this on your behalf. Your reports open once they confirm you
              have paid them back.
            </Notice>
          </div>
        )}
        {query.data?.payment_in_progress && (
          <div className="bl-due">
            <Notice tone="warning">A payment is being confirmed. Its status will update once it is done.</Notice>
          </div>
        )}

        <section className="bl-card">
          <h2>Payments</h2>

          {query.isPending ? (
            <Loading label="Loading payments…" />
          ) : query.isError ? (
            <ErrorState error={query.error} onRetry={() => void query.refetch()} title="Couldn't load your payments" />
          ) : rows.length === 0 ? (
            <p className="bl-empty">No payments yet.</p>
          ) : (
            <ul className="bl-list">
              {rows.map((s) => {
                const state = paymentState(s, 'customer');
                const price = s.prices[paidMode(s.payment_mode)];
                return (
                  <li key={s.code} className="bl-row">
                    <div className="bl-row-top">
                      <ServiceIcon code={s.code} size={40} />
                      <h3>{s.name}{s.round && s.round > 1 ? ` · round ${s.round}` : ''}</h3>
                      <strong className="bl-amount">{inr(amountOf(s))}</strong>
                    </div>
                    <p className="bl-price-note">
                      {inr(s.fee)}{price.discount > 0 && ' − discount'} + GST
                    </p>
                    <dl className="bl-meta">
                      <div>
                        <dt>Payment mode</dt>
                        <dd>{readPaymentMode(s.payment_mode) ?? payLabel(s)}</dd>
                      </div>
                      <div>
                        <dt>Status</dt>
                        <dd>
                          <span className={`bl-status ${toneClass(state.tone)}`}>
                            {state.tone === 'success' && <CheckCircle />} {state.label}
                          </span>
                        </dd>
                      </div>
                      <div className="full">
                        <dt>Transaction ID</dt>
                        <dd>
                          {s.transaction_id ? (
                            <span className="bl-txn">
                              <code>{s.transaction_id}</code>
                              <CopyButton text={s.transaction_id} className="bl-copy" />
                            </span>
                          ) : '–'}
                        </dd>
                      </div>
                    </dl>
                  </li>
                );
              })}

              {joiningFee !== null && (
                <li className="bl-row fee">
                  <div className="bl-row-top">
                    <span className="bl-icon bl-fee-icon"><CheckCircle width="18" height="18" /></span>
                    <div className="bl-fee-text">
                      <h3>Joining fee</h3>
                      <p>One-time, charged with the first payment</p>
                    </div>
                    <strong className="bl-amount">{inr(joiningFee)}</strong>
                  </div>
                  <dl className="bl-meta">
                    <div>
                      <dt>Payment mode</dt>
                      <dd>–</dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd><span className="bl-status green"><CheckCircle /> Paid</span></dd>
                    </div>
                    <div className="full">
                      <dt>Transaction ID</dt>
                      <dd>–</dd>
                    </div>
                  </dl>
                </li>
              )}
            </ul>
          )}
        </section>
      </main>

      <CustomerBottomNav />
    </div>
  );
}
