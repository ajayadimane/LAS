import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useBdCustomer } from '@/api/bd';
import { ApiError } from '@/api/client';
import { useCustomerDues, useCustomerServices } from '@/api/services';
import { useSession } from '@/auth/AuthContext';
import { address, fullName, phone } from '@/lib/customer';
import { inrShort } from '@/lib/format';
import { usePayments } from '@/lib/payments';
import { paths } from '@/routes';
import { ChevronLeftIcon, PlusIcon } from '../../components/Icons';
import { BdReportCard } from '../../components/ReportView';
import { initials } from '../../ui/display';
import { ErrorState, Loading } from '../../ui/States';
import AddServicesSheet from './AddServicesSheet';
import EditCustomerModal from './EditCustomerModal';
import PaymentOverviewSheet from './PaymentOverviewSheet';
import PaymentDue from './PaymentDue';
import ServiceList from './ServiceList';
import DocumentList from './DocumentList';
import './CustomerPage.css';

/**
 * One of the BA's customers on a phone (web: pages/bd/CustomerPreview).
 * Simplified (user, 2026-12-08): a summary on top, then four tabs instead of
 * the four-step wizard; services first, since that is where the work is.
 */
const TABS = [
  { id: 'services', label: 'Services' },
  { id: 'documents', label: 'Documents' },
  { id: 'reports', label: 'Reports' },
  { id: 'details', label: 'Details' },
] as const;
type Tab = (typeof TABS)[number]['id'];
// Older links carry ?step=1..4 (the wizard's steps).
const FROM_STEP: Record<string, Tab> = { 1: 'details', 2: 'services', 3: 'documents', 4: 'reports' };

export default function CustomerView() {
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') ?? FROM_STEP[params.get('step') ?? ''];
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'services';
  // The list's pencil (?edit=1) opens "Add services".
  const adding = params.get('edit') === '1';
  const go = (t: Tab, add = false) => {
    setParams(add ? { tab: t, edit: '1' } : { tab: t }, { replace: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const session = useSession()!; // RequireRole guarantees a BD session
  const bdId = session.userId;
  const query = useBdCustomer(bdId, id);
  const c = query.data;
  const services = useCustomerServices(bdId, c?.person_id ?? null);
  const dues = useCustomerDues(bdId, c?.person_id ?? '');
  const { totalPaid } = usePayments(services.data);
  const [editOpen, setEditOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const back = () => navigate(paths.bdCustomers);

  if (!c) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return (
      <div className="cp-page">
        <header className="cp-head">
          <div className="cp-head-row">
            <button type="button" className="cp-back" aria-label="Back" onClick={back}><ChevronLeftIcon /></button>
            <div className="cp-who"><h1>Customer</h1></div>
          </div>
        </header>
        <div className="cp-body">
          {query.isPending ? <Loading label="Loading customer…" />
            : query.isError && !notFound ? <ErrorState error={query.error} onRetry={() => query.refetch()} />
            : <p className="cp-empty">This customer could not be found. Go back and pick another.</p>}
        </div>
      </div>
    );
  }

  const personId = c.person_id ?? '';
  const name = fullName(c);
  const data = services.data;
  const all = data?.services ?? [];
  // The dues read is per service and fresh; the list's amount_due shows meanwhile.
  const due = dues.data?.total ?? c.amount_due ?? 0;
  const showDue = () => {
    go('services');
    setTimeout(() => document.getElementById('payment-due')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  };
  const requests = all.filter((s) => s.requested);
  const reports = all.filter((s) => s.opted && s.document && s.follow_up !== 'correction');
  const missingDocs = all.filter((s) => s.opted && s.can_upload && !s.document).length;
  const count = all.filter((s) => s.opted && !s.parent).length || c.services.length;

  const loadingOr = (body: () => JSX.Element) =>
    services.isPending ? <Loading label="Loading services…" />
      : services.isError ? <ErrorState error={services.error} onRetry={() => services.refetch()} />
      : body();

  return (
    <div className="cp-page">
      <header className="cp-head">
        <div className="cp-head-row">
          <button type="button" className="cp-back" aria-label="Back to customers" onClick={back}><ChevronLeftIcon /></button>
          <span className="cp-avatar">{initials(name)}</span>
          <div className="cp-who">
            <h1>{name}</h1>
            <p>{phone(c) || personId}</p>
          </div>
        </div>
        <div className="cp-stats">
          <div className="cp-stat"><span>Services</span><strong>{count}</strong></div>
          <div className="cp-stat"><span>Paid</span><strong>{data ? inrShort(totalPaid) : '–'}</strong></div>
          {due > 0 ? (
            <button type="button" className="cp-stat due" onClick={showDue} aria-label={`Payment pending ${inrShort(due)}: see details`}>
              <span>Pending ›</span><strong>{inrShort(due)}</strong>
            </button>
          ) : (
            <div className="cp-stat ok"><span>Due</span><strong>{data ? '✓ None' : '–'}</strong></div>
          )}
        </div>
      </header>

      <nav className="cp-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id}
            className={`cp-tab ${tab === t.id ? 'active' : ''}`} onClick={() => go(t.id)}>
            {t.label}
            {((t.id === 'services' && requests.length > 0) || (t.id === 'documents' && missingDocs > 0)) && <span className="dot" />}
          </button>
        ))}
      </nav>

      <main className="cp-body">
        {tab !== 'services' && requests.length > 0 && (
          <button type="button" className="cp-banner" onClick={() => go('services')}>
            {requests.length === 1 ? `${requests[0].name} needs your approval` : `${requests.length} requests need your approval`}
            <b>Review</b>
          </button>
        )}

        {tab !== 'services' && due > 0 && (
          <button type="button" className="cp-banner" style={{ background: '#fef2f2', borderColor: '#fca5a5', color: '#b91c1c' }} onClick={showDue}>
            Payment pending: {inrShort(due)} from the customer
            <b>Details</b>
          </button>
        )}

        {tab === 'services' && loadingOr(() => (
          <>
            {data!.payment_in_progress && (
              <div className="cp-processing">
                <strong>Payment being confirmed</strong>
                A payment was started but its result has not come back yet. Don&apos;t collect or pay again until it is
                confirmed; contact support if this stays here.
              </div>
            )}
            {dues.data && (
              <PaymentDue bdId={bdId} personId={personId} name={name} dues={dues.data}
                reportsLocked={all.some((s) => s.analysed && s.opted && dues.data!.dues.some((d) => d.code.split('#')[0] === s.code))} />
            )}
            <ServiceList bdId={bdId} personId={personId} data={data!} onUpload={() => go('documents')} onReport={() => go('reports')} />
            <button type="button" className="cp-add" disabled={data!.payment_in_progress} onClick={() => go('services', true)}>
              <PlusIcon width="18" height="18" /> Add services
            </button>
            <button type="button" className="cp-pay" onClick={() => setPayOpen(true)}>
              <span className="cp-pay-icon">₹</span>
              <div>
                <strong>Payment details</strong>
                <span>{inrShort(totalPaid)} paid{due > 0 ? ` · ${inrShort(due)} due` : ''} · per service</span>
              </div>
              <span aria-hidden>›</span>
            </button>
          </>
        ))}

        {tab === 'documents' && personId && (
          <DocumentList bdId={bdId} personId={personId} onAddServices={() => go('services', true)} />
        )}

        {tab === 'reports' && loadingOr(() => (
          reports.length === 0
            ? <p className="cp-empty">No reports yet. A report starts once a service&apos;s document is uploaded.</p>
            : <>{reports.map((s) => <BdReportCard key={s.code} bdId={bdId} personId={personId} service={s} />)}</>
        ))}

        {tab === 'details' && (
          <>
            <dl className="cp-details">
              {([
                ['Full name', name],
                ['Mobile number', phone(c) || 'Not added'],
                ['Email', c.email_address || 'Not added'],
                ['Customer ID', personId],
                ['Address', address(c) || 'Not added'],
              ] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
            <button type="button" className="cp-edit" disabled={!personId} onClick={() => setEditOpen(true)}>Edit email or address</button>
          </>
        )}
      </main>

      {data && (
        <AddServicesSheet open={tab === 'services' && adding} onClose={() => go('services')} bdId={bdId} personId={personId}
          opted={all.filter((s) => s.opted || s.requested).map((s) => s.code)} firstPayment={data.first_payment}
          blocked={data.payment_in_progress} onPaid={() => go('services')} />
      )}
      <PaymentOverviewSheet open={payOpen} onClose={() => setPayOpen(false)} data={data} amountDue={due} />
      {editOpen && <EditCustomerModal open onClose={() => setEditOpen(false)} bdId={bdId} customer={c} />}
    </div>
  );
}
