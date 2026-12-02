import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useBdCustomers, type BdCustomer } from "@/api/bd";
import { useCustomerServices } from "@/api/services";
import { useWalletBalance } from "@/api/wallet";
import { useSession } from "@/auth/AuthContext";
import { BdSidebar } from "@/components/layout/BdSidebar";
import { PaymentsTable, usePayments } from "@/components/PaymentsTable";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Input } from "@/components/ui/Input";
import { KpiCard } from "@/components/ui/KpiCard";
import { StatCard } from "@/components/ui/StatCard";
import { StatusPill } from "@/components/ui/StatusPill";
import { cn } from "@/lib/cn";
import { fullName, phone } from "@/lib/customer";
import { readCustomerPayment, readPaymentMode } from "@/lib/customerStatus";
import { initials, inr } from "@/lib/format";
import { paths } from "@/routes";

/**
 * Billing & invoices for the Business Associate, laid out like the customer's:
 * totals on top, then each customer's payments (the same PaymentsTable the
 * customer sees), loaded when the row is opened.
 */
export default function BdBilling() {
  const session = useSession()!; // RequireRole guarantees a BD session
  const query = useBdCustomers(session.userId);
  const wallet = useWalletBalance(session.userId);
  const [search, setSearch] = useState("");

  const customers = useMemo(() => (query.data?.customers ?? []).filter((c) => c.services.length > 0 || c.requests.length > 0), [query.data]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return customers.filter((c) => !q || fullName(c).toLowerCase().includes(q) || (digits !== "" && (c.mobile_number ?? "").includes(digits)));
  }, [customers, search]);
  const payLater = customers.filter((c) => readPaymentMode(c.payment_mode) === "Pay later").length;
  const pending = customers.filter((c) => readCustomerPayment(c).bucket === "pending").length;
  const owed = customers.reduce((sum, c) => sum + readCustomerPayment(c).due, 0);
  const stat = (v: ReactNode) => (query.isPending ? "–" : v);
  const collected = wallet.isPending ? "–" : wallet.isError || wallet.data.available_amount === null ? "Unavailable" : inr(wallet.data.available_amount);

  return (
    <div className="flex min-h-full flex-col bg-background lg:flex-row">
      <BdSidebar active="billing" />

      <main className="min-w-0 flex-1 px-4 py-8 sm:px-6 lg:px-10 lg:py-10">
        <h1 className="text-3xl font-extrabold tracking-tight">Billing & invoices</h1>
        <p className="mt-2 text-sm text-muted-foreground">Payment details for each of your customers' services.</p>

        <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
          <StatCard label="Service fee collected" value={collected} />
          <StatCard label="Customers on Pay later" value={stat(payLater)} tone="warning" />
          <KpiCard label="Customers awaiting payment" value={stat(pending)} tone={pending > 0 ? "danger" : "info"}
            caption={owed > 0 ? `${inr(owed)} still owed on Pay later` : undefined} />
        </div>

        <section className="mt-8 overflow-hidden rounded-2xl border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5">
            <h2 className="text-lg font-bold">Payments by customer</h2>
            <div className="w-full sm:w-72">
              <Input icon="search" className="h-10 bg-muted/50" placeholder="Search name or phone…" value={search}
                onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" />
            </div>
          </div>
          {query.isPending ? (
            <Message>Loading customers…</Message>
          ) : query.isError ? (
            <Message>
              <p>{query.error.message}</p>
              <Button variant="outline" size="sm" className="mt-3 rounded-lg" onClick={() => query.refetch()}>Try again</Button>
            </Message>
          ) : visible.length === 0 ? (
            <Message>{customers.length === 0 ? "No payments yet." : "No customers match this search."}</Message>
          ) : (
            <ul className="divide-y border-t">
              {visible.map((c) => <CustomerPayments key={c.person_id ?? fullName(c)} bdId={session.userId} c={c} />)}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

function CustomerPayments({ bdId, c }: { bdId: string; c: BdCustomer }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const name = fullName(c);
  const pay = readCustomerPayment(c);
  const mode = readPaymentMode(c.payment_mode);
  const id = c.person_id;

  return (
    <li>
      <button type="button" aria-expanded={open} disabled={!id} onClick={() => setOpen((o) => !o)}
        className={cn("flex w-full flex-wrap items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/40", open && "bg-accent/40")}>
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border bg-muted text-xs font-bold">{initials(name)}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-bold">{name}</span>
          <span className="block text-xs text-muted-foreground">
            {phone(c)} · {c.services.length} {c.services.length === 1 ? "service" : "services"}
          </span>
        </span>
        <span className="flex items-center gap-2">
          {mode && <StatusPill tone="neutral">{mode}</StatusPill>}
          <StatusPill tone={pay.tone} icon={pay.due > 0 ? "alertcircle" : undefined}>
            {pay.label}{pay.due > 0 && ` · ${inr(pay.due)}`}
          </StatusPill>
          <Icon name="right" className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-90")} />
        </span>
      </button>
      {open && id && (
        <div className="border-t bg-muted/20 px-5 py-4">
          <CustomerPaymentsTable bdId={bdId} personId={id} />
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="outline" className="rounded-lg" onClick={() => navigate(`${paths.bdCustomer(id)}?step=2`)}>
              <Icon name="eye" /> Open customer
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function CustomerPaymentsTable({ bdId, personId }: { bdId: string; personId: string }) {
  const query = useCustomerServices(bdId, personId);
  const { totalPaid } = usePayments(query.data);
  return (
    <>
      <div className="overflow-hidden rounded-2xl border bg-card">
        <PaymentsTable query={query} viewer="bd" />
      </div>
      {query.data && (
        <p className="mt-3 text-right text-sm">
          <span className="text-muted-foreground">Total paid, incl. GST: </span>
          <span className="font-bold tabular-nums">{inr(totalPaid)}</span>
        </p>
      )}
    </>
  );
}

function Message({ children }: { children: ReactNode }) {
  return <div className="border-t px-5 py-10 text-center text-muted-foreground">{children}</div>;
}
