import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useBdCustomers } from '@/api/bd';
import { useWalletBalance } from '@/api/wallet';
import { useSession } from '@/auth/AuthContext';
import { filterCounts } from '@/lib/customerFilters';
import { inrShort } from '@/lib/format';
import { paths } from '@/routes';
import { BellIcon, ArrowUpRightIcon, UploadIcon } from '../../components/Icons';
import personAddIcon from '../../images/person_add.png';
import groupAddIcon from '../../images/group_add.png';
import billingIcon from '../../images/billing_icon.png';
import escalationIcon from '../../images/Escalation_Icon.png';
import useHorizontalScroll from '../../hooks/useHorizontalScroll';
import BaeUserMenu from './BaeUserMenu';
import BaeBottomNav from '../../components/BaeBottomNav';
import { Soon } from '../../ui/States';
import './BaeDashboard.css';

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

type ChipType = 'rupee' | 'upload' | 'flag' | 'user';
function ChipIcon({ type }: { type: ChipType }) {
  if (type === 'rupee') return <span className="chip-rupee">₹</span>;
  if (type === 'upload') return <UploadIcon width="17" height="17" strokeWidth={2.2} />;
  if (type === 'flag') return <img src={escalationIcon} alt="" className="chip-img" />;
  return <span className="chip-rupee">!</span>;
}

// Large faint background illustrations for the tiles
const watermarks = {
  addCustomer: (
    <svg viewBox="0 0 100 100" fill="currentColor">
      <circle cx="58" cy="34" r="18" />
      <path d="M22 100c0-22 16-38 36-38s36 16 36 38z" />
      <path d="M14 30h8v-8h6v8h8v6h-8v8h-6v-8h-8z" />
    </svg>
  ),
  customers: (
    <svg viewBox="0 0 100 100" fill="currentColor">
      <circle cx="36" cy="36" r="16" />
      <circle cx="72" cy="34" r="14" />
      <path d="M4 100c0-20 14-34 32-34s32 14 32 34z" />
      <path d="M60 64c4-2 8-3 12-3 16 0 28 13 28 30v9H74c0-15-5-28-14-36z" />
    </svg>
  ),
  actions: (
    <svg viewBox="0 0 100 100" fill="currentColor">
      <path d="M38 6h24a6 6 0 0 1 6 6v4H32v-4a6 6 0 0 1 6-6z" />
      <rect x="14" y="14" width="72" height="86" rx="10" />
      <rect x="30" y="40" width="40" height="7" rx="3.5" fill="#fff" fillOpacity="0.55" />
      <rect x="30" y="56" width="40" height="7" rx="3.5" fill="#fff" fillOpacity="0.55" />
      <rect x="30" y="72" width="26" height="7" rx="3.5" fill="#fff" fillOpacity="0.55" />
    </svg>
  ),
  escalations: (
    <svg viewBox="0 0 100 100" fill="currentColor">
      <rect x="10" y="10" width="12" height="90" rx="2" />
      <path d="M22 14h46l8 10h20v50H58l-8-10H22z" />
    </svg>
  ),
};

function Tile({ to, tone, icon, count, title, subtitle, watermark, soon }: {
  to?: string; tone: string; icon: string; count?: number | null; title: string; subtitle: string;
  watermark: keyof typeof watermarks; soon?: boolean;
}) {
  const body = (
    <>
      <span className="bae-tile-watermark" aria-hidden="true">{watermarks[watermark]}</span>
      <div className="bae-tile-top">
        <span className="bae-tile-icon"><img src={icon} alt="" /></span>
        <span className="bae-tile-right">
          {soon ? <Soon>Soon</Soon> : count != null && <span className="bae-tile-count">{count}</span>}
          {!soon && <span className="bae-tile-arrow"><ArrowUpRightIcon width="13" height="13" strokeWidth={2.4} /></span>}
        </span>
      </div>
      <div className="bae-tile-text">
        <h3>{title}</h3>
        <p>{subtitle}</p>
      </div>
    </>
  );
  if (!to) return <div className={`bae-tile tone-${tone}`} aria-disabled="true" style={{ cursor: 'default' }}>{body}</div>;
  return <Link to={to} className={`bae-tile tone-${tone}`}>{body}</Link>;
}


/** The customer-list filter a "Needs you today" chip opens. */
const customersWith = (filter: string) => `${paths.bdCustomers}?filter=${filter}`;

export default function BaeDashboard() {
  const bdId = useSession()!.userId;
  const customers = useBdCustomers(bdId);
  const wallet = useWalletBalance(bdId);
  const chips = useHorizontalScroll();

  const list = useMemo(() => customers.data?.customers ?? [], [customers.data]);
  const counts = useMemo(() => filterCounts(list), [list]);
  const requests = list.filter((c) => c.requests.length > 0).length;

  // Computed from the customer list; only what the BA can act on.
  const needs = [
    requests > 0 && { id: 'requests', label: `${requests} request${requests === 1 ? '' : 's'} to authorise`, tone: 'blue', icon: 'user' as const, to: paths.bdCustomers },
    counts.pending > 0 && { id: 'payments', label: `${counts.pending} payment${counts.pending === 1 ? '' : 's'} pending`, tone: 'orange', icon: 'rupee' as const, to: customersWith('pending') },
    counts['not-uploaded'] > 0 && { id: 'uploads', label: `${counts['not-uploaded']} upload${counts['not-uploaded'] === 1 ? '' : 's'} pending`, tone: 'blue', icon: 'upload' as const, to: customersWith('not-uploaded') },
  ].filter(Boolean) as { id: string; label: string; tone: string; icon: ChipType; to: string }[];
  const pendingTotal = requests + counts.pending + counts['not-uploaded'];

  const balance = wallet.data?.available_amount;

  return (
    <div className="bae-page">
      <header className="bae-header">
        <BaeUserMenu bdId={bdId} greeting={greeting()} />
        <span className="bae-escalation-btn" aria-disabled="true" title="Coming soon" style={{ opacity: 0.75 }}>
          <BellIcon />
          <span>Escalation</span>
          <Soon>Soon</Soon>
        </span>
      </header>

      <section className="bae-wallet">
        <div className="bae-wallet-head">
          <span className="bae-wallet-label">Wallet balance · service fees collected</span>
        </div>
        <p className="bae-wallet-amount">
          {wallet.isPending ? '…' : wallet.isError ? (
            <button type="button" onClick={() => wallet.refetch()} style={{ color: '#fff', fontSize: 14, textDecoration: 'underline' }}>
              Couldn't load. Retry
            </button>
          ) : balance == null ? '—' : inrShort(balance)}
        </p>
      </section>

      <section>
        <div className="bae-section-head">
          <h4>Needs you today</h4>
          {!customers.isPending && <span className="bae-pending-pill">{pendingTotal} pending</span>}
        </div>
        <div className="bae-chips" ref={chips.ref} onScroll={chips.onScroll}>
          {customers.isPending ? (
            <span className="bae-chip chip-blue">Loading…</span>
          ) : customers.isError ? (
            <button type="button" className="bae-chip chip-red" onClick={() => customers.refetch()}>Couldn't load customers. Retry</button>
          ) : needs.length === 0 ? (
            <span className="bae-chip chip-blue">All caught up</span>
          ) : (
            needs.map((c) => (
              <Link key={c.id} to={c.to} className={`bae-chip chip-${c.tone}`}>
                <ChipIcon type={c.icon} />
                <span>{c.label}</span>
              </Link>
            ))
          )}
        </div>
        {chips.bar.visible && (
          <div className="bae-scrollbar">
            <button type="button" className="bae-scroll-arrow" aria-label="Scroll left" disabled={chips.bar.atStart} onClick={() => chips.scrollBy(-140)}>◂</button>
            <div className="bae-scroll-track">
              <span className="bae-scroll-thumb" style={{ width: `${chips.bar.width}%`, left: `${chips.bar.left}%` }} />
            </div>
            <button type="button" className="bae-scroll-arrow" aria-label="Scroll right" disabled={chips.bar.atEnd} onClick={() => chips.scrollBy(140)}>▸</button>
          </div>
        )}
      </section>

      <section className="bae-grid">
        <Tile to={paths.bdAddCustomer} tone="mint" icon={personAddIcon} watermark="addCustomer" title="Add customer" subtitle="New borrower or update" />
        <Tile to={paths.bdCustomers} tone="teal" icon={groupAddIcon} watermark="customers" count={customers.data ? list.length : null} title="My customers" subtitle="Track every borrower" />
        <Tile to={paths.bdBilling} tone="amber" icon={billingIcon} watermark="actions" count={customers.data ? counts.pending : null} title="Billing & Invoices" subtitle="Payments by customer" />
        <Tile tone="rose" icon={escalationIcon} watermark="escalations" soon title="Escalations" subtitle="From your supervisor" />
      </section>

      <BaeBottomNav />
    </div>
  );
}
