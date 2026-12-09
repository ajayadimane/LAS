import { useMemo, useState, type SVGProps } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBdCustomers, type BdCustomer } from '@/api/bd';
import { useCustomerServices } from '@/api/services';
import { useWalletBalance } from '@/api/wallet';
import { useSession } from '@/auth/AuthContext';
import { fullName } from '@/lib/customer';
import { matchesSearch } from '@/lib/customerFilters';
import { isGuaranteed, readCustomerPayment, readPaymentMode } from '@/lib/customerStatus';
import { inr } from '@/lib/format';
import { amountOf, isPaid, paymentState, usePayments } from '@/lib/payments';
import { paidMode } from '@/lib/pricing';
import { paths } from '@/routes';
import { CopyButton } from './PaymentOverview';
import BaeBottomNav from '../../components/BaeBottomNav';
import { ErrorState, Loading } from '../../ui/States';
import { initials } from '../../ui/display';
import './PaymentOverviewSheet.css'; // .po-copy
import './BaeBilling.css';
import { ServiceIcon } from '../../ui/ServiceIcon';

const formatMobile = (m: string | null) => (m ? `+91 ${m.slice(0, 5)} ${m.slice(5)}` : '');
const PAGE = 4;

const svg: SVGProps<SVGSVGElement> = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.9, 'aria-hidden': true } as SVGProps<SVGSVGElement>;
const BackIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><path d="M19 12H5M11 6l-6 6 6 6" /></svg>;
const SearchIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="17" height="17" {...svg} {...p}><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>;
const ArrowIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="17" height="17" {...svg} {...p}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
const AlertIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="14" height="14" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5h.01" /></svg>;
const CheckIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="14" height="14" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.7 2.7L16 9.7" /></svg>;
const EyeIcon = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" width="17" height="17" {...svg} {...p}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>;

function StatusChip({ pending, label, amount }: { pending: boolean; label?: string; amount?: number }) {
  return pending
    ? <span className="bb-chip red"><AlertIcon /> {label ?? 'Payment pending'}{amount ? ` · ${inr(amount)}` : ''}</span>
    : <span className="bb-chip green"><CheckIcon /> {label ?? 'Paid'}</span>;
}

/** One customer's service lines, loaded when the row is opened (as on the web Billing page). */
function CustomerLines({ bdId, c, onOpenCustomer }: { bdId: string; c: BdCustomer; onOpenCustomer: () => void }) {
  const query = useCustomerServices(bdId, c.person_id!);
  const { rows, joiningFee, totalPaid } = usePayments(query.data);
  const due = readCustomerPayment(c).due;

  if (query.isPending) return <div className="bb-detail"><Loading label="Loading payments…" /></div>;
  if (query.isError) return <div className="bb-detail"><ErrorState error={query.error} onRetry={() => query.refetch()} /></div>;

  return (
    <div className="bb-detail">
      <ul className="bb-lines">
        {rows.map((s) => {
          const state = paymentState(s, 'bd');
          const price = s.prices[paidMode(s.payment_mode)];
          return (
            <li key={s.code} className="bb-line">
              <div className="bb-line-top">
                <ServiceIcon code={s.code} size={34} />
                <span className="bb-line-name">
                  <strong>{s.name}</strong>
                  <span>{readPaymentMode(s.payment_mode) ?? '–'}</span>
                </span>
                <span className="bb-line-amt">
                  <strong>{inr(amountOf(s))}</strong>
                  <span>{inr(s.fee)}{price.discount > 0 ? ' – discount' : ''} + GST</span>
                </span>
              </div>
              <div className="bb-line-foot">
                <StatusChip pending={!isPaid(s)} label={state.label} />
                {s.transaction_id ? (
                  <span className="bb-txn">
                    <code>{s.transaction_id}</code>
                    <CopyButton text={s.transaction_id} />
                  </span>
                ) : (
                  <span className="bb-dash">Txn ID –</span>
                )}
              </div>
            </li>
          );
        })}
        {joiningFee !== null && (
          <li className="bb-line fee">
            <div className="bb-line-top">
              <span className="bb-line-icon plain"><CheckIcon width="17" height="17" /></span>
              <span className="bb-line-name">
                <strong>Joining fee</strong>
                <span>One-time, charged with the first payment</span>
              </span>
              <span className="bb-line-amt"><strong>{inr(joiningFee)}</strong></span>
            </div>
            <div className="bb-line-foot"><StatusChip pending={false} /><span className="bb-dash">Txn ID –</span></div>
          </li>
        )}
      </ul>

      <p className="bb-total">Total paid, incl. GST: <strong>{inr(totalPaid)}</strong></p>
      {due > 0 && <p className="bb-owed">Still owed on Pay later: <strong>{inr(due)}</strong></p>}
      <button type="button" className="bb-open" onClick={onOpenCustomer}>
        <EyeIcon /> Open customer
      </button>
    </div>
  );
}

function CustomerRow({ bdId, c, open, onToggle, onOpenCustomer }: {
  bdId: string; c: BdCustomer; open: boolean; onToggle: () => void; onOpenCustomer: () => void;
}) {
  const name = fullName(c);
  const pay = readCustomerPayment(c);
  const mode = readPaymentMode(c.payment_mode);
  return (
    <li className={`bb-row ${open ? 'open' : ''}`}>
      <button type="button" className="bb-row-head" aria-expanded={open} onClick={onToggle} disabled={!c.person_id}>
        <span className="bb-avatar">{initials(name)}</span>
        <span className="bb-who">
          <strong>{name}</strong>
          <span>{formatMobile(c.mobile_number)} · {c.services.length} service{c.services.length === 1 ? '' : 's'}</span>
          <span className="bb-chips">
            {mode && <span className="bb-chip grey">{mode}</span>}
            <StatusChip pending={pay.bucket === 'pending'} label={pay.label} amount={pay.due} />
          </span>
        </span>
        <ArrowIcon className={`bb-arrow ${open ? 'down' : ''}`} />
      </button>
      {open && c.person_id && <CustomerLines bdId={bdId} c={c} onOpenCustomer={onOpenCustomer} />}
    </li>
  );
}

export default function BaeBilling() {
  const navigate = useNavigate();
  const bdId = useSession()!.userId;
  const query = useBdCustomers(bdId);
  const wallet = useWalletBalance(bdId);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  // Customers with something to bill: an opted service or a request.
  const customers = useMemo(
    () => (query.data?.customers ?? []).filter((c) => c.services.length > 0 || c.requests.length > 0),
    [query.data],
  );
  const stats = {
    onLater: customers.filter((c) => isGuaranteed(c.payment_mode)).length,
    awaiting: customers.filter((c) => readCustomerPayment(c).bucket === 'pending').length,
    owed: customers.reduce((sum, c) => sum + readCustomerPayment(c).due, 0),
  };
  const collected = wallet.isPending ? '…' : wallet.isError || wallet.data.available_amount === null ? 'Unavailable' : inr(wallet.data.available_amount);
  const list = customers.filter((c) => matchesSearch(c, search));
  const visible = list.slice(0, shown);

  return (
    <div className="bb-page">
      <header className="bb-header">
        <button type="button" className="bb-back" aria-label="Back" onClick={() => navigate(paths.bdDashboard)}><BackIcon /></button>
        <div>
          <h1>Billing &amp; invoices</h1>
          <p>Payment details for each of your customers' services.</p>
        </div>
      </header>

      <div className="bb-stats">
        <div className="bb-stat white wide">
          <span>Service fee collected</span>
          <strong>{collected}</strong>
        </div>
        <div className="bb-stat amber">
          <span>Customers on Pay later</span>
          <strong>{query.isPending ? '–' : stats.onLater}</strong>
        </div>
        <div className="bb-stat red">
          <span>Customers awaiting payment</span>
          <strong>{query.isPending ? '–' : stats.awaiting}</strong>
          {stats.owed > 0 && <small>{inr(stats.owed)} still owed on Pay later</small>}
        </div>
      </div>

      <section className="bb-card">
        <div className="bb-card-head">
          <h2>Payments by customer</h2>
          <label className="bb-search">
            <SearchIcon />
            <input
              type="search"
              placeholder="Search name or phone…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }}
              aria-label="Search customers by name or phone"
            />
          </label>
        </div>

        {query.isPending ? (
          <Loading label="Loading customers…" />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : list.length === 0 ? (
          <p className="bb-empty">{customers.length === 0 ? 'No payments yet.' : <>No customers match “{search}”.</>}</p>
        ) : (
          <ul className="bb-list">
            {visible.map((c) => (
              <CustomerRow
                key={c.person_id ?? fullName(c)}
                bdId={bdId}
                c={c}
                open={openId === c.person_id}
                onToggle={() => setOpenId(openId === c.person_id ? null : c.person_id)}
                onOpenCustomer={() => c.person_id && navigate(`${paths.bdCustomer(c.person_id)}?step=2`)}
              />
            ))}
          </ul>
        )}

        {list.length > shown && (
          <button type="button" className="bb-more" onClick={() => setShown((n) => n + PAGE)}>
            View more ({list.length - shown} left)
          </button>
        )}
      </section>

      <BaeBottomNav />
    </div>
  );
}
