import { useEffect, useMemo, useRef, useState, type SVGProps } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useBdCustomers, type BdCustomer } from '@/api/bd';
import { useSession } from '@/auth/AuthContext';
import { fullName } from '@/lib/customer';
import {
  CUSTOMER_FILTERS, filterCounts, matchesFilter, matchesSearch,
  type CustomerFilter, type CustomerFilterTone,
} from '@/lib/customerFilters';
import { readCustomerPayment, readDocsColumn, readPaymentMode } from '@/lib/customerStatus';
import { inrShort } from '@/lib/format';
import { paths } from '@/routes';
import {
  ChevronLeftIcon, ChevronRightIcon, PhoneIcon, ClockIcon, EyeIcon, CloseIcon,
} from '../../components/Icons';
import useHorizontalScroll from '../../hooks/useHorizontalScroll';
import { ErrorState, Loading } from '../../ui/States';
import { avatarTone, initials, statusTone, timeAgo } from '../../ui/display';
import './CustomerDirectory.css';

const PAGE_SIZE = 5;

type Sort = 'recent' | 'oldest' | 'name';
const SORTS: { id: Sort; label: string }[] = [
  { id: 'recent', label: 'Recently added' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'name', label: 'Name (A–Z)' },
];

const CHIP_TONE: Record<CustomerFilterTone, string> = { navy: 'dark', info: 'blue', warning: 'amber', danger: 'red', violet: 'violet' };
const isFilter = (v: string | null): v is CustomerFilter => CUSTOMER_FILTERS.some(([id]) => id === v);

const formatMobile = (m: string) => `+91 ${m.slice(0, 5)} ${m.slice(5)}`;
const createdMs = (c: BdCustomer) => (c.created_at ? Date.parse(c.created_at) || 0 : 0);

/* Small icons only used on this screen */
const SearchIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" {...p}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M20 20l-4.8-4.8" />
  </svg>
);
const MicIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
  </svg>
);
const SortIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...p}>
    <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
    <circle cx="15" cy="6" r="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="17" cy="18" r="2" />
  </svg>
);
const PencilIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" {...p}>
    <path d="M15.2 4.3a1.6 1.6 0 0 1 2.3 0l2.2 2.2a1.6 1.6 0 0 1 0 2.3L9 19.5l-4.6 1.1a.8.8 0 0 1-1-1L4.5 15z" />
  </svg>
);


// The Web Speech API is not in TypeScript's DOM types.
type Recognition = {
  lang: string; interimResults: boolean; start: () => void;
  onresult: (e: { results: { [i: number]: { [j: number]: { transcript: string } } } }) => void;
  onend: () => void; onerror: () => void;
};
const SpeechRecognition: (new () => Recognition) | undefined =
  typeof window !== 'undefined'
    ? (window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition
    : undefined;

/**
 * The one thing that matters most about a customer, so cards differ at a
 * glance: owed money first, then their requests, documents, the report, done.
 */
function cardLook(c: BdCustomer, due: number, docs: string): { tone: string; label: string } {
  if (due > 0) return { tone: 'red', label: 'Payment pending' };
  if (c.requests.length > 0) return { tone: 'orange', label: 'Needs your approval' };
  if (c.services.length === 0) return { tone: 'violet', label: 'New · choose services' };
  if (docs === 'not-uploaded') return { tone: 'amber', label: 'Documents needed' };
  if (docs === 'done') return { tone: 'green', label: 'All done' };
  return { tone: 'blue', label: 'Awaiting report' };
}

function CustomerCard({ c, onPreview, onEdit }: { c: BdCustomer; onPreview: () => void; onEdit: () => void }) {
  const name = fullName(c);
  const docs = readDocsColumn(c.doc_status, c.services);
  const pay = readCustomerPayment(c);
  const mode = readPaymentMode(c.payment_mode);
  const created = createdMs(c);
  const look = cardLook(c, pay.due, docs.bucket);

  return (
    <article className={`cd-card look-${look.tone}`}>
      <div className="cd-card-main">
        <div className="cd-card-top">
          <span className={`cd-avatar av-${avatarTone(c.person_id ?? name)}`}>{initials(name)}</span>
          <div className="cd-who">
            <span className="cd-look"><i />{look.label}</span>
            <h3>{name}</h3>
            {c.mobile_number && (
              <a href={`tel:+91${c.mobile_number}`} className="cd-phone">
                <PhoneIcon width="14" height="14" /> {formatMobile(c.mobile_number)}
              </a>
            )}
            <p className="cd-svc-line">
              {c.services.length === 0 ? 'No services yet'
                : `${c.services.length} service${c.services.length === 1 ? '' : 's'} · ${c.services.map((s) => s.name).join(', ')}`}
            </p>
          </div>
        </div>

        <div className="cd-badges">
          {pay.due > 0 ? (
            <span className="cd-pill due">Payment pending · {inrShort(pay.due)}</span>
          ) : c.services.length > 0 && (
            <span className={`cd-pill ${pay.bucket === 'paid' ? 'paid' : 'wait'}`}>
              {pay.bucket === 'paid' ? '✓ ' : ''}{pay.label}{mode ? ` · ${mode}` : ''}
            </span>
          )}
          {c.services.length > 0 && (
            <span className={`cd-status st-${statusTone(docs.tone)}`}>
              <i /> {docs.label}
            </span>
          )}
          {c.requests.length > 0 && (
            <span className="cd-pill ask">{c.requests.length} request{c.requests.length === 1 ? '' : 's'} to approve</span>
          )}
        </div>
      </div>

      <div className="cd-card-foot">
        <span className="cd-activity"><ClockIcon width="17" height="17" /> {created ? `Added ${timeAgo(created)}` : 'Registered'}</span>
        <div className="cd-foot-actions">
          <button type="button" className="cd-preview" onClick={onPreview}>
            <EyeIcon width="18" height="18" /> Preview
          </button>
          <button type="button" className="cd-edit" aria-label={`Add services for ${name}`} onClick={onEdit}>
            <PencilIcon />
          </button>
        </div>
      </div>
    </article>
  );
}

export default function CustomerDirectory() {
  const navigate = useNavigate();
  const bdId = useSession()!.userId;
  const customers = useBdCustomers(bdId);
  const [params] = useSearchParams();
  const initial = params.get('filter');
  const [filter, setFilter] = useState<CustomerFilter>(isFilter(initial) ? initial : 'all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('recent');
  const [sortOpen, setSortOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [listening, setListening] = useState(false);
  const chips = useHorizontalScroll();
  const sortRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const all = useMemo(() => customers.data?.customers ?? [], [customers.data]);
  const counts = useMemo(() => filterCounts(all), [all]);

  const results = useMemo(() => {
    const list = all.filter((c) => matchesFilter(c, filter) && matchesSearch(c, query));
    return list.sort((a, b) => {
      if (sort === 'name') return fullName(a).localeCompare(fullName(b));
      if (sort === 'oldest') return createdMs(a) - createdMs(b);
      return createdMs(b) - createdMs(a);
    });
  }, [all, filter, query, sort]);

  const pageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const start = (current - 1) * PAGE_SIZE;
  const visible = results.slice(start, start + PAGE_SIZE);

  useEffect(() => { setPage(1); }, [filter, query, sort]);

  useEffect(() => {
    if (!sortOpen) return undefined;
    const close = (e: MouseEvent) => { if (!sortRef.current?.contains(e.target as Node)) setSortOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [sortOpen]);

  const goToPage = (n: number) => {
    setPage(n);
    listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const startVoice = () => {
    if (!SpeechRecognition || listening) return;
    const rec = new SpeechRecognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => setQuery(e.results[0][0].transcript);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    setListening(true);
    rec.start();
  };

  return (
    <div className="cd-page">
      <header className="cd-header">
        <button type="button" className="cd-back" aria-label="Back" onClick={() => navigate(paths.bdDashboard)}>
          <ChevronLeftIcon width="18" height="18" />
        </button>
        <h1>Customer Directory</h1>
        <span className="cd-count">{customers.data ? counts.all : "…"}</span>

        <div className="cd-sort-wrap" ref={sortRef}>
          <button
            type="button"
            className="cd-sort"
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((o) => !o)}
          >
            Sort <SortIcon />
          </button>
          {sortOpen && (
            <ul className="cd-sort-menu" role="menu">
              {SORTS.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sort === s.id}
                    className={sort === s.id ? 'active' : ''}
                    onClick={() => { setSort(s.id); setSortOpen(false); }}
                  >
                    {s.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </header>

      {/* Filter chips */}
      <div className="cd-chips" ref={chips.ref} onScroll={chips.onScroll} role="tablist" aria-label="Filter customers">
        {CUSTOMER_FILTERS.map(([id, label, tone]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={`cd-chip tone-${CHIP_TONE[tone]} ${filter === id ? 'active' : ''}`}
            onClick={() => setFilter(id)}
          >
            {label}
            <span className="cd-chip-count">{customers.data ? counts[id] : '…'}</span>
          </button>
        ))}
      </div>
      {chips.bar.visible && (
        <div className="cd-scrollbar">
          <button type="button" className="cd-scroll-arrow" aria-label="Scroll left" disabled={chips.bar.atStart} onClick={() => chips.scrollBy(-140)}>◂</button>
          <div className="cd-scroll-track">
            <span className="cd-scroll-thumb" style={{ width: `${chips.bar.width}%`, left: `${chips.bar.left}%` }} />
          </div>
          <button type="button" className="cd-scroll-arrow" aria-label="Scroll right" disabled={chips.bar.atEnd} onClick={() => chips.scrollBy(140)}>▸</button>
        </div>
      )}

      {/* Search */}
      <div className="cd-search">
        <SearchIcon className="cd-search-icon" />
        <input
          type="search"
          placeholder="Search borrower name or mobile..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search customers"
        />
        {query ? (
          <button type="button" className="cd-search-btn" aria-label="Clear search" onClick={() => setQuery('')}>
            <CloseIcon width="16" height="16" />
          </button>
        ) : (
          <button
            type="button"
            className={`cd-search-btn ${listening ? 'listening' : ''}`}
            aria-label="Search by voice"
            disabled={!SpeechRecognition}
            onClick={startVoice}
          >
            <MicIcon />
          </button>
        )}
      </div>

      {/* List */}
      <div className="cd-list" ref={listRef}>
        {customers.isPending ? (
          <Loading label="Loading customers…" />
        ) : customers.isError ? (
          <ErrorState error={customers.error} onRetry={() => customers.refetch()} />
        ) : visible.length > 0 ? (
          visible.map((c) => (
            <CustomerCard
              key={c.person_id ?? fullName(c)}
              c={c}
              onPreview={() => c.person_id && navigate(paths.bdCustomer(c.person_id))}
              onEdit={() => c.person_id && navigate(`${paths.bdCustomer(c.person_id)}?edit=1`)}
            />
          ))
        ) : (
          <div className="cd-empty">
            <SearchIcon />
            <p>No borrowers match {query ? <>“{query}”</> : 'this filter'}.</p>
          </div>
        )}
      </div>

      {/* Pagination */}
      {results.length > 0 && (
        <footer className="cd-pager">
          <p>
            Showing <strong>{start + 1}–{start + visible.length}</strong> of {results.length} borrower{results.length === 1 ? '' : 's'}
          </p>
          <div className="cd-pager-btns">
            <button type="button" aria-label="Previous page" disabled={current <= 1} onClick={() => goToPage(current - 1)}>
              <ChevronLeftIcon width="18" height="18" />
            </button>
            <button type="button" aria-label="Next page" disabled={current >= pageCount} onClick={() => goToPage(current + 1)}>
              <ChevronRightIcon width="18" height="18" />
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
