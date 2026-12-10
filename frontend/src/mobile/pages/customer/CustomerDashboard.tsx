import { useCallback, useEffect, useRef, useState, type SVGProps } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMyProfile, useMyServices } from '@/api/customer';
import { mainServices, useCatalog, type CatalogService, type CustomerService } from '@/api/services';
import { useSession } from '@/auth/AuthContext';
import { clearSession } from '@/auth/session';
import { inrShort } from '@/lib/format';
import { amountOf } from '@/lib/payments';
import { discountText, gstText } from '@/lib/pricing';
import { SERVICE_STEPS, canUploadNow, payLabel, serviceProgress, serviceStatus } from '@/lib/serviceProgress';
import { paths } from '@/routes';
import CustomerBottomNav from '../../components/CustomerBottomNav';
import { useBalanceText, useCustomerSheet } from '../../components/CustomerModals';
import FollowUps from '../../components/FollowUps';
import { byCustomerOrder, serviceArt } from '../../serviceArt';
import { ErrorState, Loading, Notice } from '../../ui/States';
import FeedbackButton from './FeedbackButton';
import HowItWorks from './HowItWorks';
import ServiceDetailsSheet, { toneClass } from './ServiceDetailsSheet';
import ServicePayModal from './ServicePayModal';
import './CustomerDashboard.css';
import { ServiceIcon } from '../../ui/ServiceIcon';

/* ---------- icons ---------- */
type P = SVGProps<SVGSVGElement>;
const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const MenuIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="22" height="22" {...svg} strokeWidth="2" {...p}><path d="M5 7h14M5 12h14M5 17h14" /></svg>
);
const WalletIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="15" height="15" {...svg} strokeWidth="1.8" {...p}>
    <rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 14.5h2" />
  </svg>
);
const SparkIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="15" height="15" {...svg} strokeWidth="1.8" {...p}>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15v4M17 17h4" />
  </svg>
);
const InfoIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="16" height="16" {...svg} strokeWidth="1.8" {...p}>
    <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
  </svg>
);
const CheckCircle = (p: P) => (
  <svg viewBox="0 0 24 24" width="15" height="15" {...svg} strokeWidth="1.9" {...p}>
    <circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.7 2.7L16 9.7" />
  </svg>
);
const ClockIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="15" height="15" {...svg} strokeWidth="1.9" {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></svg>
);
const GlobeIcon = (p: P) => (
  <svg viewBox="0 0 24 24" width="15" height="15" {...svg} strokeWidth="1.8" {...p}>
    <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
  </svg>
);
const ArrowRight = (p: P) => (
  <svg viewBox="0 0 24 24" width="16" height="16" {...svg} strokeWidth="2" {...p}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);

/* ---------- one catalogue service ---------- */
function ServiceTile({ service: c, gst, state, blocked, onOptIn, onViewDetails }: {
  service: CatalogService;
  gst: string;
  /** The customer's own record of it, once opted or requested. */
  state: CustomerService | undefined;
  blocked: boolean;
  onOptIn: () => void;
  onViewDetails: () => void;
}) {
  const art = serviceArt(c.code);
  const taken = !!state;
  const saving = c.prices.pay_later.total - c.prices.pay_now.total;
  const done = state ? serviceProgress(state) : 0;
  const status = state ? serviceStatus(state) : null;

  let badge;
  if (state) {
    badge = state.requested
      ? <span className="sc-badge amber"><ClockIcon /> Requested</span>
      : <span className="sc-badge green"><CheckCircle /> Opted</span>;
  } else if (c.external) {
    badge = <span className="sc-badge blue"><GlobeIcon /> Partner</span>;
  } else if (saving > 0) {
    badge = <span className="sc-badge green"><SparkIcon /> Save {inrShort(saving)}</span>;
  }

  return (
    <article className={`sc-card ${taken ? 'opted' : ''}`} id={`sc-${c.code}`}>
      <div className="sc-top">
        <ServiceIcon code={c.code} size={52} className={taken ? 'solid' : ''} />
        {badge}
      </div>
      <h3>{c.name}</h3>
      <p className="sc-desc">{c.description || art.blurb}</p>

      {state && status && (
        <div className="sc-progress">
          <div className="sc-progress-head">
            <span>Progress</span>
            <em className={`sc-pill ${toneClass(status.tone)}`}><i /> {status.label}</em>
          </div>
          <ol className="sc-bars" aria-label={`${done} of ${SERVICE_STEPS.length} steps done`}>
            {SERVICE_STEPS.map((step, i) => (
              <li key={step} className={i < done ? 'done' : i === done ? 'next' : ''} />
            ))}
          </ol>
        </div>
      )}

      <div className="sc-foot">
        {state ? (
          <div>
            <span className="sc-label">{payLabel(state)}</span>
            <strong className="sc-price">{inrShort(amountOf(state))}</strong>
          </div>
        ) : (
          <div>
            <span className="sc-label">Service fee</span>
            <strong className="sc-price">{inrShort(c.fee)}</strong>
            {!c.external && <small>+ {gst} = {inrShort(c.prices.pay_later.total)}</small>}
          </div>
        )}
        {state ? (
          <button type="button" className="sc-btn outline" onClick={onViewDetails}>
            View details <ArrowRight />
          </button>
        ) : c.external ? (
          c.portal_url ? (
            <a className="sc-btn" href={c.portal_url} target="_blank" rel="noopener noreferrer">
              Visit partner portal <ArrowRight />
            </a>
          ) : (
            <button type="button" className="sc-btn outline" disabled>On partner portal</button>
          )
        ) : (
          <button type="button" className="sc-btn" disabled={blocked} onClick={onOptIn}>
            Opt in <ArrowRight />
          </button>
        )}
      </div>
    </article>
  );
}

/**
 * The customer's dashboard on a phone: the same data and rules as the web
 * CustomerHome (wallet, guide, services with progress, report follow-ups,
 * feedback), in the colleague's mobile layout.
 */
export default function CustomerDashboard() {
  const navigate = useNavigate();
  const session = useSession()!; // RequireRole guarantees a customer session
  const profile = useMyProfile();
  const state = useMyServices();
  const catalog = useCatalog();
  const { balance } = useBalanceText();
  const { open: openSheet } = useCustomerSheet();
  const [payFor, setPayFor] = useState<CatalogService | null>(null);
  const closePay = useCallback(() => setPayFor(null), []);
  const [detailCode, setDetailCode] = useState<string | null>(null);
  const closeDetails = useCallback(() => setDetailCode(null), []);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const p = profile.data;
  const firstName = p?.first_name && p.first_name.toUpperCase() !== 'NA' ? p.first_name : null;
  const services = state.data?.services ?? [];
  const mine = services.filter((s) => s.opted || s.requested);
  const blocked = !state.data || state.data.payment_in_progress;
  const list = catalog.data ? byCustomerOrder(mainServices(catalog.data.services)) : [];
  const detailService = detailCode ? services.find((s) => s.code === detailCode) ?? null : null;
  const pricing = catalog.data?.pricing;
  const off = pricing ? discountText(pricing) : null;

  // "Go to my services": scroll to the first service still needing an upload and flash it.
  const goToUploads = () => {
    const target = mine.find((s) => !s.parent && canUploadNow(s));
    const el = document.getElementById(target ? `sc-${target.code}` : 'our-services');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('sc-flash');
    requestAnimationFrame(() => el.classList.add('sc-flash'));
  };

  const signOut = () => {
    clearSession();
    navigate(paths.signIn, { replace: true });
  };

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <div className="cd-home">
      <header className="ch-header">
        <div className="ch-brand">
          <span className="ch-logo">LAS</span>
          <div>
            <p className="ch-brand-name">LAS</p>
            <p className="ch-brand-sub">Customer Portal</p>
          </div>
        </div>
        <div className="ch-header-right" ref={menuRef}>
          <button type="button" className="ch-avatar" aria-label="Profile" onClick={() => openSheet('profile')}>
            {(firstName?.[0] ?? 'C').toUpperCase()}
          </button>
          <button type="button" className="ch-menu-btn" aria-label="Menu" aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}>
            <MenuIcon />
          </button>
          {menuOpen && (
            <ul className="ch-menu" role="menu">
              <li><button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openSheet('passbook'); }}>Passbook</button></li>
              <li><Link role="menuitem" to={paths.customerBilling}>Billing</Link></li>
              <li><button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openSheet('profile'); }}>Profile</button></li>
              <li><button type="button" role="menuitem" className="danger" onClick={signOut}>Sign out</button></li>
            </ul>
          )}
        </div>
      </header>

      <main className="ch-body">
        <p className="ch-eyebrow"><i /> Customer Portal / Loan Advisor Service</p>
        <h1 className="ch-welcome">Welcome {firstName ?? 'back'}</h1>

        {/* Service Fee Account */}
        <button type="button" className="ch-wallet2" aria-label="Open Service Fee Account" onClick={() => openSheet('passbook')}>
          <p className="ch-w-id"><WalletIcon /> LAS ID {session.userId}</p>
          <h2>Service Fee Account</h2>
          <p className="ch-w-label">Available balance</p>
          <p className="ch-w-balance">{balance}</p>
        </button>

        <HowItWorks services={state.data?.services} pricing={pricing}
          joiningFee={state.data?.first_payment && catalog.data ? catalog.data.joining_fee_prices.pay_later.total : null}
          onGoToMyServices={goToUploads} />

        {/* Services */}
        <div className="ch-services-head" id="our-services">
          <h2>Our Services</h2>
          <span className="ch-pill grey">Mandatory &amp; Add-ons</span>
        </div>
        <p className="ch-services-sub">
          Choose advisory and verification services tailored for your loan application.
          {mine.length > 0 && ' Select an opted service to see its documents, payment and report.'}
        </p>
        {catalog.data && <span className="ch-pill blue ch-options"><SparkIcon /> {list.length} options available</span>}
        {off && <p className="ch-banner"><InfoIcon /> Pay now and save {off} on the service fees.</p>}
        {state.data?.payment_in_progress && (
          <div className="ch-gap">
            <Notice tone="warning">A payment is being confirmed. You can choose new services once it is done.</Notice>
          </div>
        )}
        {state.isError && (
          <ErrorState error={state.error} onRetry={() => void state.refetch()} title="Couldn't load your services" />
        )}

        {catalog.isPending ? (
          <Loading label="Loading services…" />
        ) : catalog.isError ? (
          <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} title="Couldn't load the services" />
        ) : (
          <div className="sc-list">
            {list.map((c) => (
              <ServiceTile
                key={c.code}
                service={c}
                gst={pricing ? gstText(pricing) : 'GST'}
                state={mine.find((m) => m.code === c.code)}
                blocked={blocked}
                onOptIn={() => setPayFor(c)}
                onViewDetails={() => setDetailCode(c.code)}
              />
            ))}
          </div>
        )}

        {state.data && <FollowUps scope={{ viewer: 'customer' }} services={state.data.services} />}
      </main>

      {state.data && (
        <ServicePayModal service={payFor} firstPayment={state.data.first_payment} bdId={p?.broker_id ?? null} onClose={closePay} />
      )}
      <ServiceDetailsSheet service={detailService} pricing={pricing} onClose={closeDetails} />

      <FeedbackButton services={services} />
      <CustomerBottomNav />
    </div>
  );
}
