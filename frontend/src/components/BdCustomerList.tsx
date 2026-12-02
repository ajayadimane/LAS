import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useBdCustomers, type BdCustomer, type OptedService } from "@/api/bd";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { Icon } from "@/components/ui/Icon";
import { Input } from "@/components/ui/Input";
import { Pagination } from "@/components/ui/Pagination";
import { StatusPill, type Tone } from "@/components/ui/StatusPill";
import { cn } from "@/lib/cn";
import { fullName, phone } from "@/lib/customer";
import { readCustomerPayment, readDocsColumn, readPaymentMode, readServiceStatus } from "@/lib/customerStatus";
import { initials, inr } from "@/lib/format";
import { serviceIcon } from "@/lib/serviceIcons";
import { paths } from "@/routes";

/** The BA's customer list (filters, search, paging), shared by the dashboard and the Customers page. */

type Filter = "all" | "awaiting" | "not-uploaded" | "pending" | "no-services";
type FilterTone = "navy" | "info" | "warning" | "danger" | "violet";

const matches = (c: BdCustomer, filter: Filter) =>
  filter === "all" ||
  (filter === "awaiting" && readDocsColumn(c.doc_status, c.services).bucket === "awaiting") ||
  (filter === "not-uploaded" && readDocsColumn(c.doc_status, c.services).bucket === "not-uploaded") ||
  (filter === "pending" && readCustomerPayment(c).bucket === "pending") ||
  (filter === "no-services" && c.services.length === 0);

export function BdCustomerList({ bdId, pageSize = 5, className }: { bdId: string; pageSize?: number; className?: string }) {
  const navigate = useNavigate();
  const query = useBdCustomers(bdId);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = pageSize;

  const customers = useMemo(() => query.data?.customers ?? [], [query.data]);
  const counts = useMemo(
    () => ({
      all: customers.length,
      awaiting: customers.filter((c) => matches(c, "awaiting")).length,
      "not-uploaded": customers.filter((c) => matches(c, "not-uploaded")).length,
      pending: customers.filter((c) => matches(c, "pending")).length,
      "no-services": customers.filter((c) => matches(c, "no-services")).length,
    }),
    [customers],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    return customers.filter(
      (c) =>
        matches(c, filter) &&
        (!q || fullName(c).toLowerCase().includes(q) || (qDigits !== "" && (c.mobile_number ?? "").includes(qDigits))),
    );
  }, [customers, filter, search]);

  // Back to page 1 whenever the view changes; the vendor has no paging, so this is client-side.
  useEffect(() => setPage(1), [filter, search]);
  const pageRows = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const chips: Array<[Filter, string, FilterTone]> = [
    ["all", "All", "navy"],
    ["awaiting", "Docs awaiting report", "info"],
    ["not-uploaded", "Docs not uploaded", "warning"],
    ["pending", "Payment pending", "danger"],
    ["no-services", "No services opted", "violet"],
  ];

  return (
    <section className={cn("overflow-hidden rounded-2xl border bg-card shadow-card", className)}>
      <div className="flex flex-wrap items-center gap-2.5 p-5">
        {chips.map(([value, label, tone]) => (
          <FilterChip key={value} label={label} count={query.isPending ? undefined : counts[value]} tone={tone}
            active={filter === value} onClick={() => setFilter(value)} />
        ))}
        <div className="min-w-[180px] flex-1 lg:ml-auto">
          <Input icon="search" className="h-10 bg-muted/50" placeholder="Search name or phone…" value={search}
            onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" />
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="bg-accent/70 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="min-w-[240px] px-6 py-4">Name</th>
              <th className="min-w-[260px] px-5 py-4">Services opted</th>
              <th className="px-5 py-4">Payment status</th>
              <th className="px-5 py-4">Docs uploaded</th>
              <th className="px-6 py-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {query.isPending ? (
              <Message>Loading customers…</Message>
            ) : query.isError ? (
              <Message>
                <p>{query.error.message}</p>
                <Button variant="outline" size="sm" className="mt-3 rounded-lg" onClick={() => query.refetch()}>Try again</Button>
              </Message>
            ) : customers.length === 0 ? (
              <Message>
                <p>No customers yet.</p>
                <Button size="sm" className="mt-3 rounded-lg" onClick={() => navigate(paths.bdAddCustomer)}>
                  <Icon name="plus" /> Add your first customer
                </Button>
              </Message>
            ) : visible.length === 0 ? (
              <Message>No customers match this view.</Message>
            ) : (
              pageRows.map((c) => <CustomerRow key={c.person_id ?? fullName(c)} c={c} />)
            )}
          </tbody>
        </table>
      </div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={visible.length} onPage={setPage} noun="customers" />
    </section>
  );
}

function CustomerRow({ c }: { c: BdCustomer }) {
  const navigate = useNavigate();
  const name = fullName(c);
  const pay = readCustomerPayment(c);
  const mode = readPaymentMode(c.payment_mode);
  const docs = readDocsColumn(c.doc_status, c.services);
  const id = c.person_id;

  return (
    <tr className="even:bg-muted/30">
      <td className="px-6 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-bold">{initials(name)}</span>
          <div className="min-w-0">
            <p className="break-words font-bold leading-snug">{name}</p>
            {c.mobile_number && (
              <p className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                <Icon name="phone" className="h-3 w-3 shrink-0" /> {phone(c)}
              </p>
            )}
          </div>
        </div>
      </td>
      <td className="px-5 py-4">
        <ServicesCell services={c.services} />
        {c.requests.length > 0 && (
          <button className="mt-2" onClick={() => navigate(paths.bdCustomer(id!))} disabled={!id}
            title={`Requested: ${c.requests.map((r) => r.name).join(", ")}`}>
            <StatusPill tone="warning" icon="alertcircle">
              {c.requests.length} {c.requests.length === 1 ? "request" : "requests"} to authorize
            </StatusPill>
          </button>
        )}
      </td>
      <td className="px-5 py-4">
        <StatusPill tone={pay.tone} icon={pay.due > 0 ? "alertcircle" : undefined}>{pay.label}</StatusPill>
        {pay.due > 0 && <p className="mt-1 text-xs font-semibold tabular-nums text-danger-foreground">{inr(pay.due)} due</p>}
        {mode && <p className="mt-1 text-xs text-muted-foreground">{mode}</p>}
      </td>
      <td className="px-5 py-4">
        <StatusPill tone={docs.tone} icon={docs.bucket === "not-uploaded" ? "upload" : undefined} dot={docs.bucket !== "not-uploaded"}>
          {docs.label}
        </StatusPill>
      </td>
      <td className="px-6 py-4">
        {id && (
          <div className="flex items-center justify-end gap-3">
            <button className="flex items-center gap-1.5 rounded-lg px-2 py-1 font-medium hover:bg-muted" onClick={() => navigate(paths.bdCustomer(id))}>
              <Icon name="eye" /> Preview
            </button>
            <button aria-label={`Edit ${name}`} className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => navigate(`${paths.bdCustomer(id)}?edit=1`)}>
              <Icon name="pencil" />
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

const TONE_TEXT: Record<Tone, string> = {
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  info: "text-info-foreground",
  neutral: "text-muted-foreground",
  danger: "text-danger-foreground",
  violet: "text-violet-foreground",
};

const SHOWN = 3;

/** Each opted service as a chip: icon, name, and where it stands (coloured by status). */
function ServicesCell({ services }: { services: OptedService[] }) {
  if (services.length === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-violet-foreground/40 bg-violet px-2.5 py-1 text-xs font-semibold text-violet-foreground">
        <Icon name="plus" className="h-3.5 w-3.5" /> No services yet
      </span>
    );
  }
  const shown = services.slice(0, SHOWN);
  const more = services.slice(SHOWN);
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={`${services.length} services opted`}>
      {shown.map((s) => {
        const status = readServiceStatus(s.status ?? null);
        return (
          <li key={s.code} title={`${s.name}: ${status.label}`}
            className="inline-flex max-w-full items-center gap-2 rounded-lg border bg-card py-1 pl-1 pr-2.5 shadow-sm">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
              <Icon name={serviceIcon(s.code)} className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-xs font-semibold">{s.name}</span>
              <span className={cn("flex items-center gap-1 text-[10px] font-medium", TONE_TEXT[status.tone])}>
                <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
                {status.label}
              </span>
            </span>
          </li>
        );
      })}
      {more.length > 0 && (
        <li title={more.map((s) => `${s.name}: ${readServiceStatus(s.status ?? null).label}`).join("\n")}
          className="inline-flex items-center rounded-lg border bg-muted px-2.5 text-xs font-semibold text-muted-foreground">
          +{more.length} more
        </li>
      )}
    </ul>
  );
}

function Message({ children }: { children: ReactNode }) {
  return (
    <tr>
      <td colSpan={5} className="px-5 py-10 text-center text-muted-foreground">{children}</td>
    </tr>
  );
}
