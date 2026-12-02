import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useBdCustomers } from "@/api/bd";
import { useWalletBalance } from "@/api/wallet";
import { useSession } from "@/auth/AuthContext";
import { BdCustomerList } from "@/components/BdCustomerList";
import { BdSidebar } from "@/components/layout/BdSidebar";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { ComingSoon } from "@/components/ui/ComingSoon";
import { KpiCard } from "@/components/ui/KpiCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { readCustomerPayment } from "@/lib/customerStatus";
import { inr } from "@/lib/format";
import { paths } from "@/routes";

const amount = (n: number | null) => (n === null ? "—" : inr(n));

export default function BdDashboard() {
  const navigate = useNavigate();
  const session = useSession()!; // RequireRole guarantees a BD session
  const query = useBdCustomers(session.userId);
  const wallet = useWalletBalance(session.userId);

  const customers = useMemo(() => query.data?.customers ?? [], [query.data]);
  const counts = {
    all: customers.length,
    requests: customers.filter((c) => c.requests.length > 0).length,
    pending: customers.filter((c) => readCustomerPayment(c).bucket === "pending").length,
  };
  // Pay later: the pool paid, the customer still owes the BA until it is confirmed.
  const owed = customers.reduce((sum, c) => sum + readCustomerPayment(c).due, 0);

  const stat = (n: number) => (query.isPending ? "–" : n);

  return (
    <div className="flex min-h-full flex-col bg-background lg:flex-row">
      <BdSidebar active="dashboard" />

      <main className="min-w-0 flex-1 px-4 py-8 sm:px-6 lg:px-8 lg:py-8">
        <PageHeader
          title="Welcome back"
          subtitle={<span className="mt-1 inline-block rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-foreground">BA ID: {session.userId}</span>}
          actions={
            <>
              <ComingSoon>
                <Button variant="outline" disabled className="h-10 rounded-full border-danger-foreground/40 bg-danger/40 text-danger-foreground">
                  <Icon name="bell" /> Escalation
                </Button>
              </ComingSoon>
            </>
          }
        />

        <section className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-primary/20 bg-gradient-to-r from-accent via-card to-accent/40 px-6 py-5 shadow-sm">
          <div className="flex min-w-0 items-center gap-4">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-primary/20 bg-success/60 text-accent-foreground shadow-sm">
              <Icon name="userplus" className="h-7 w-7" />
            </span>
            <div className="min-w-0">
              <h2 className="text-lg font-bold leading-6">Start Customer Onboarding</h2>
              <p className="mt-0.5 text-sm font-medium text-muted-foreground">Start a new customer onboarding journey.</p>
            </div>
          </div>
          <Button size="xl" className="cta-pop" onClick={() => navigate(paths.bdAddCustomer)}>
            <Icon name="plus" className="h-5 w-5" /> Add Customer
          </Button>
        </section>

        <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
          <KpiCard size="lg" label="Total Customers Onboarded" value={stat(counts.all)} tone="warning" icon="usercheck"
            caption="All active client portfolios" dot />
          <KpiCard size="lg" label="Awaiting Your Authorization" value={stat(counts.requests)} tone="info" icon="shieldcheck"
            caption="Requires BA sign-off" dot />
          <KpiCard size="lg" label="Payment Pending" value={stat(counts.pending)} tone={counts.pending > 0 ? "danger" : "plain"}
            icon="alertcircle" dot
            caption={owed > 0 ? `${inr(owed)} still owed on Pay later` : "No customer owes a payment"} />
          <KpiCard
            size="lg"
            label="Total Service Fee Collected"
            tone="success"
            icon="rupee"
            value={wallet.isPending ? "–" : wallet.isError ? <span className="text-xl">Unavailable</span> : amount(wallet.data.available_amount)}
            caption={
              wallet.isError ? (
                <button className="underline" onClick={() => wallet.refetch()}>Retry</button>
              ) : wallet.data ? (
                <>
                  Available · Total {amount(wallet.data.total_amount)}
                  {!!wallet.data.locked_amount && ` · locked ${amount(wallet.data.locked_amount)}`}
                </>
              ) : null
            }
            // action={
            //   <ComingSoon>
            //     <span className="flex items-center gap-1 whitespace-nowrap text-sm font-semibold opacity-60">View Account <Icon name="right" className="h-3.5 w-3.5" /></span>
            //   </ComingSoon>
            // }
          />
        </div>


        <BdCustomerList bdId={session.userId} className="mt-6" />
      </main>
    </div>
  );
}
