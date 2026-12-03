import { useCallback, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useMyProfile, useMyServices, useRequestServices } from "@/api/customer";
import { mainServices, useCatalog, type CatalogService, type CustomerService, type PaymentChoice, type Pricing, type ServiceDetails } from "@/api/services";
import { FeeTag, PriceBreakdown, SavingsHint } from "@/components/PriceBreakdown";
import { FollowUpServices } from "@/components/SubServicesPanel";
import { ServiceDetailsFields, detailsComplete, detailsPayload } from "@/components/ServiceDetailsFields";
import { useWalletBalance } from "@/api/wallet";
import { useSession } from "@/auth/AuthContext";
import { clearSession } from "@/auth/session";
import {
  CustomerServiceDetails,
  type DetailTab,
  SERVICE_STEPS,
  payLabel,
  serviceProgress,
  serviceStatus,
} from "@/components/CustomerServiceDetails";
import { CustomerGuide } from "@/components/CustomerGuide";
import { FeedbackDialog } from "@/components/FeedbackDialog";
import { AppSidebar, type NavItem } from "@/components/layout/AppSidebar";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { StatusPill } from "@/components/ui/StatusPill";
import { useToast } from "@/components/ui/Toast";
import { UpiQr, upiLink } from "@/components/ui/UpiQr";
import { UPI_ID } from "@/data/catalog";
import { cn } from "@/lib/cn";
import { address, fullName, phone } from "@/lib/customer";
import { inr, inrShort } from "@/lib/format";
import { serviceIcon } from "@/lib/serviceIcons";
import { gstText, paidMode, quoteFor } from "@/lib/pricing";
import { paths } from "@/routes";

/**
 * The customer's dashboard, laid out as in the demo ("Customer dashboard").
 *
 * Choosing a service with Pay later sends a guarantee request to the BD;
 * nothing is charged until the BD stands guarantor. While the QR is a
 * placeholder, Pay now also waits for the BD to confirm the payment arrived.
 * Feedback & grievance opens a side sheet (FeedbackDialog): feedback, or a
 * grievance that gets a ticket, a priority and goes to the support center.
 */

export default function CustomerHome() {
  const navigate = useNavigate();
  const session = useSession()!; // RequireRole guarantees a customer session
  const profile = useMyProfile();
  const state = useMyServices();
  const wallet = useWalletBalance(session.userId);
  // Other customer pages open the Wallet and Profile dialogs via ?open=.
  const [params] = useSearchParams();
  const [dialog, setDialog] = useState<"new" | "profile" | "account" | "feedback" | null>(() => {
    const open = params.get("open");
    return open === "wallet" ? "account" : open === "profile" ? "profile" : open === "feedback" ? "feedback" : null;
  });
  const closeDialog = useCallback(() => setDialog(null), []);
  // The service whose details sheet is open (by code, so it shows fresh data after a refetch).
  const [detail, setDetail] = useState<{ code: string; tab: DetailTab } | null>(null);
  const openDetail = (code: string, tab: DetailTab = "overview") => setDetail({ code, tab });
  const closeDetail = useCallback(() => setDetail(null), []);

  const mine = state.data?.services.filter((s) => s.opted || s.requested) ?? [];
  const detailService = detail ? state.data?.services.find((s) => s.code === detail.code) ?? null : null;
  const catalog = useCatalog();
  // A service picked from the "Our Services" grid opens the dialog on it.
  const [preselect, setPreselect] = useState<CatalogService | null>(null);
  // The "How it works" guide: open for a new customer (or after they last left it
  // open), closed once they have chosen to hide it.
  const guideRef = useRef<HTMLElement>(null);
  const myServicesRef = useRef<HTMLElement>(null);
  const [guidePref, setGuidePref] = useState<boolean | null>(() => (params.get("open") === "guide" ? true : readGuidePref()));
  const guideOpen = guidePref ?? (state.isSuccess && mine.length === 0);
  const toggleGuide = () => { const next = !guideOpen; setGuidePref(next); writeGuidePref(next); };
  const showGuide = () => {
    setGuidePref(true);
    writeGuidePref(true);
    requestAnimationFrame(() => guideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const p = profile.data;
  const name = p ? fullName(p) : "";
  const balance = wallet.isPending ? "–" : wallet.isError || wallet.data.available_amount === null ? "Unavailable" : inr(wallet.data.available_amount);

  const nav: NavItem[] = [
    { label: "Dashboard", icon: "grid", active: true },
    { label: "Service Fee Account", icon: "wallet", onClick: () => setDialog("account") },
    { label: "Billing & invoices", icon: "receipt", onClick: () => navigate(paths.customerBilling) },
    { label: "Profile", icon: "user", onClick: () => setDialog("profile") },
    { label: "How it works", icon: "compass", onClick: showGuide },
    { label: "Feedback & grievance", icon: "message", onClick: () => setDialog("feedback") },
  ];

  return (
    <div className="flex min-h-full flex-col bg-background lg:flex-row">
      <AppSidebar roleLabel="Customer" userName={name || "Customer"} userPhone={p ? phone(p) : `ID ${session.userId}`}
        items={nav} onSignOut={clearSession} />

      <main className="min-w-0 flex-1 px-4 pb-24 pt-8 sm:px-6 lg:px-10 lg:pt-10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-2 rounded-full bg-accent px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-accent-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" /> Customer portal / Loan advisor services
            </span>
            <h1 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-4xl">
              Welcome{p?.first_name ? ` ${p.first_name}` : " back"}
            </h1>
          </div>
          <button onClick={() => setDialog("account")} aria-label="Open Service Fee Account"
            className="w-44 rounded-xl bg-gradient-to-br from-primary to-navy p-3 text-left text-primary-foreground shadow-cta transition-transform hover:-translate-y-0.5">
            <span className="flex items-center gap-1.5 text-[10px] opacity-80"><Icon name="wallet" className="h-3 w-3" /> LAS ID {session.userId}</span>
            <span className="mt-0.5 block text-xs font-bold">Service Fee Account</span>
            <span className="mt-2 block text-[9px] uppercase tracking-wider opacity-70">Available balance</span>
            <span className="block text-lg font-extrabold tabular-nums">{balance}</span>
          </button>
        </div>

        <CustomerGuide ref={guideRef} services={state.data?.services} pricing={catalog.data?.pricing}
          joiningFee={state.data?.first_payment && catalog.data ? catalog.data.joining_fee_prices.pay_later.total : null}
          open={guideOpen} onToggle={toggleGuide} onChooseService={() => setDialog("new")}
          onShowMyServices={() => myServicesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })} />

        <header ref={myServicesRef} className="mt-8 flex scroll-mt-6 flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-xl font-bold">
              Our Services <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Mandatory &amp; Add-ons</span>
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Choose advisory and verification services tailored for your loan application.
              {mine.length > 0 && " Select an opted service to see its documents, payment and report."}
            </p>
          </div>
          {catalog.data && (
            <StatusPill tone="info" icon="sparkle">{mainServices(catalog.data.services).length} options available</StatusPill>
          )}
        </header>

        {catalog.data && <div className="mt-4"><SavingsHint pricing={catalog.data.pricing} /></div>}
        {state.data?.payment_in_progress && (
          <p className="mt-4 rounded-xl border border-warning-foreground/20 bg-warning/50 px-4 py-3 text-sm text-warning-foreground">
            A payment is being confirmed. You can choose new services once it is done.
          </p>
        )}
        <div className="mt-5 grid auto-rows-fr grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {catalog.isPending && [0, 1, 2].map((i) => <ServiceCardSkeleton key={i} />)}
          {catalog.isError && <p className="text-sm text-destructive">{catalog.error.message}</p>}
          {catalog.data && mainServices(catalog.data.services).map((c) => (
            <ServiceCard key={c.code} service={c} pricing={catalog.data.pricing} state={mine.find((m) => m.code === c.code)}
              disabled={!state.data || state.data.payment_in_progress}
              onChoose={() => { setPreselect(c); setDialog("new"); }}
              onOpen={() => openDetail(c.code)} />
          ))}
        </div>

        {state.isError && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-5 py-4 text-sm">
            <span className="text-destructive">Couldn't load your services: {state.error.message}</span>
            <Button variant="outline" size="sm" className="rounded-lg" onClick={() => state.refetch()}>Try again</Button>
          </div>
        )}

        {state.data && <FollowUpServices scope={{ viewer: "customer" }} services={state.data.services} />}

        <div className="fixed bottom-6 right-6 z-20">
          <Button onClick={() => setDialog("feedback")} aria-label="Feedback and grievance"
            className="group h-12 rounded-full pl-4 pr-5 shadow-cta transition-transform hover:-translate-y-0.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary-foreground/15">
              <Icon name="message" className="h-4 w-4" />
            </span>
            <span className="hidden sm:inline">Feedback / grievance</span>
            <span className="sm:hidden">Help</span>
          </Button>
        </div>
      </main>

      {state.data && (
        <NewServiceDialog key={preselect?.code ?? "list"} initial={preselect} open={dialog === "new"}
          onClose={() => { setDialog(null); setPreselect(null); }} services={state.data.services}
          firstPayment={state.data.first_payment} blocked={state.data.payment_in_progress} bdId={p?.broker_id ?? null} />
      )}
      <Dialog open={dialog === "profile"} onClose={() => setDialog(null)} title="Profile">
        {p ? (
          <div className="space-y-4">
            {([["Name", name], ["Mobile", phone(p)], ["Email", p.email_address ?? "Not added"], ["Address", address(p) || "Not added"]] as const).map(([label, value]) => (
              <div key={label}>
                <p className="text-xs font-medium text-muted-foreground">{label}</p>
                <p className="mt-0.5 text-sm font-semibold">{value}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{profile.isError ? profile.error.message : "Loading…"}</p>
        )}
        <p className="text-xs text-muted-foreground">To update these details, contact your Business Associate.</p>
      </Dialog>
      <FeedbackDialog open={dialog === "feedback"} onClose={closeDialog} profile={p} services={mine} />
      <CustomerServiceDetails service={detailService} pricing={catalog.data?.pricing} open={detailService !== null}
        initialTab={detail?.tab} onClose={closeDetail} />
      <Dialog open={dialog === "account"} onClose={() => setDialog(null)} title="Service Fee Account">
        <p className="text-sm text-muted-foreground">Current balance <span className="font-bold text-foreground">{balance}</span></p>
        {wallet.data && wallet.data.locked_amount !== null && wallet.data.locked_amount > 0 && (
          <p className="text-sm text-muted-foreground">Locked {inr(wallet.data.locked_amount)}</p>
        )}
      </Dialog>
    </div>
  );
}

const GUIDE_KEY = "las.customer.guideOpen";

/** Whether the customer last left the guide open (null: never chose). Storage may be unavailable. */
function readGuidePref(): boolean | null {
  try {
    const v = localStorage.getItem(GUIDE_KEY);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
}

function writeGuidePref(open: boolean) {
  try {
    localStorage.setItem(GUIDE_KEY, open ? "1" : "0");
  } catch {
    /* the choice just isn't remembered */
  }
}

/** One catalogue service in the "Our Services" grid. Opted ones show their progress and open their details. */
function ServiceCard({ service: c, pricing, state, disabled, onChoose, onOpen }: {
  service: CatalogService;
  pricing: Pricing;
  state: CustomerService | undefined;
  disabled: boolean;
  onChoose: () => void;
  onOpen: () => void;
}) {
  const taken = !!state;
  const status = state ? serviceStatus(state) : null;
  const full = c.prices.pay_later;
  const now = c.prices.pay_now;
  const cta = taken ? "View details" : c.external ? (c.portal_url ? "Visit partner portal" : "On partner portal") : "Opt in";

  const inner = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span className={cn("flex h-12 w-12 items-center justify-center rounded-2xl transition-colors",
          taken ? "bg-primary text-primary-foreground shadow-cta" : "bg-accent text-accent-foreground group-hover:bg-primary group-hover:text-primary-foreground")}>
          <Icon name={serviceIcon(c.code)} className="h-6 w-6" />
        </span>
        {taken ? (
          <StatusPill tone="success" icon="checkcircle">Opted</StatusPill>
        ) : c.external ? (
          <StatusPill tone="info" icon="globe">Partner</StatusPill>
        ) : now.total < full.total ? (
          <StatusPill tone="success" icon="sparkle">Save {inrShort(full.total - now.total)}</StatusPill>
        ) : null}
      </div>

      <p className="mt-4 text-lg font-bold leading-snug">{c.name}</p>
      <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-muted-foreground">{c.description}</p>

      {state && status && (
        <div className="mt-4 rounded-xl border bg-card/80 p-3">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Progress</span>
            <StatusPill tone={status.tone} dot>{status.label}</StatusPill>
          </div>
          <ProgressBar service={state} />
        </div>
      )}

      <div className="mt-auto flex items-end justify-between gap-3 border-t pt-4">
        {taken && state ? (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{payLabel(state)}</p>
            <p className="text-lg font-extrabold tabular-nums">{inrShort(state.prices[paidMode(state.payment_mode)].total)}</p>
          </div>
        ) : (
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Service fee</p>
            <p className="text-lg font-extrabold tabular-nums">{inrShort(full.fee)}</p>
            <p className="text-[11px] text-muted-foreground">+ {gstText(pricing)} = {inrShort(full.total)}</p>
          </div>
        )}
        <span className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold transition-colors",
          taken ? "border bg-card text-foreground group-hover:border-primary group-hover:text-primary"
            : "bg-primary text-primary-foreground group-hover:bg-primary/90")}>
          {cta} {!(c.external && !c.portal_url) && <Icon name="right" className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />}
        </span>
      </div>
    </>
  );
  const box = cn("group relative flex h-full flex-col rounded-2xl border p-5 text-left transition-all duration-200",
    taken ? "border-primary/40 bg-gradient-to-br from-accent to-card shadow-card"
      : "bg-card shadow-card hover:-translate-y-1 hover:border-primary/40 hover:shadow-lg",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary");

  if (taken) return <button type="button" className={cn(box, "hover:-translate-y-1 hover:shadow-lg")} onClick={onOpen}>{inner}</button>;
  if (c.external) {
    return c.portal_url
      ? <a href={c.portal_url} target="_blank" rel="noopener noreferrer" className={box}>{inner}</a>
      : <div className={box}>{inner}</div>;
  }
  return <button type="button" className={cn(box, "disabled:pointer-events-none disabled:opacity-60")} disabled={disabled} onClick={onChoose}>{inner}</button>;
}

function ProgressBar({ service }: { service: CustomerService }) {
  const done = serviceProgress(service);
  return (
    <div className="flex gap-1" aria-label={`${done} of ${SERVICE_STEPS.length} steps done`}>
      {SERVICE_STEPS.map((step, i) => (
        <span key={step} title={step}
          className={cn("h-1.5 flex-1 rounded-full", i < done ? "bg-primary" : i === done ? "bg-primary/30" : "bg-border")} />
      ))}
    </div>
  );
}

function ServiceCardSkeleton() {
  return (
    <div className="flex h-64 animate-pulse flex-col rounded-2xl border bg-card p-5">
      <div className="h-12 w-12 rounded-2xl bg-muted" />
      <div className="mt-4 h-5 w-2/3 rounded bg-muted" />
      <div className="mt-3 h-3 w-full rounded bg-muted" />
      <div className="mt-2 h-3 w-4/5 rounded bg-muted" />
      <div className="mt-auto flex justify-between border-t pt-4">
        <div className="h-8 w-20 rounded bg-muted" />
        <div className="h-9 w-24 rounded-lg bg-muted" />
      </div>
    </div>
  );
}

function NewServiceDialog({ initial, open, onClose, services, firstPayment, blocked, bdId }: {
  /** Open straight on this service (picked from the grid). */
  initial?: CatalogService | null;
  open: boolean;
  onClose: () => void;
  services: CustomerService[];
  firstPayment: boolean;
  blocked: boolean;
  bdId: string | null;
}) {
  const toast = useToast();
  const catalog = useCatalog();
  const request = useRequestServices();
  const [chosen, setChosen] = useState<CatalogService | null>(initial ?? null);
  const [mode, setMode] = useState<PaymentChoice | null>(null);
  const [consent, setConsent] = useState(false);
  const [details, setDetails] = useState<ServiceDetails>({});

  const reset = () => { setChosen(null); setMode(null); setConsent(false); setDetails({}); request.reset(); };
  const close = () => { reset(); onClose(); };
  const taken = (code: string) => services.some((s) => s.code === code && (s.opted || s.requested));
  const pricing = catalog.data?.pricing;
  const quote = (m: PaymentChoice) =>
    quoteFor(chosen ? [chosen] : [], firstPayment && catalog.data ? catalog.data.joining_fee_prices : null, m);
  const nowTotal = quote("pay_now").total;
  const laterTotal = quote("pay_later").total;
  const split = quote("joining_now");
  const saving = laterTotal - nowTotal;
  const current = quote(mode ?? "pay_later");
  const total = current.total;
  const yourBd = bdId ? `Your BA (ID ${bdId})` : "Your BA";
  const detailsDone = !chosen || detailsComplete([chosen], details);

  const send = (m: PaymentChoice) =>
    request.mutate(
      {
        services: [chosen!.code],
        mode: m,
        customer_consent: m !== "pay_now" && consent,
        details: detailsPayload([chosen!], details),
      },
      {
        onSuccess: (res) => {
          toast(
            res.awaiting_bd
              ? m === "joining_now"
                ? "Request sent to your BA. Upload opens once they confirm your joining fee and stand guarantor."
                : m === "pay_later"
                ? "Request sent to your BA. Upload opens once they stand guarantor."
                : "Payment sent to your BA to confirm. Upload opens once they do."
              : `Payment received. You can now upload documents for ${chosen!.name}.`,
            "success",
          );
          close();
        },
      },
    );

  return (
    <Dialog open={open} onClose={close} title={chosen ? chosen.name : "Choose new service"} wide>
      {chosen ? (
        <>
          <button onClick={reset} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
            <Icon name="left" /> All services
          </button>
          <div className="rounded-xl border p-4">
            <ServiceInfo s={chosen} />
            {pricing && (
              <PriceBreakdown className="mt-3 border-t pt-3" lines={current.lines} pricing={pricing}
                mode={mode} saving={saving}
                split={mode === "joining_now" ? { now: current.now, later: current.later } : undefined} />
            )}
          </div>
          {chosen.details.length > 0 && (
            <ServiceDetailsFields service={chosen} values={details} onChange={setDetails} disabled={request.isPending} />
          )}
          <p className="text-sm font-semibold">How would you like to pay?</p>
          <div className={cn("grid grid-cols-1 gap-3", firstPayment ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
            {([
              ["pay_now", "Pay now", "Pay everything by UPI QR", nowTotal],
              ["pay_later", "Pay later", "Your BA stands guarantor", laterTotal],
              ...(firstPayment ? [["joining_now", "Joining fee now", "Services later, your BA stands guarantor", split.now] as const] : []),
            ] as const).map(([m, title, text, amount]) => (
              <button key={m} onClick={() => { setMode(m); setConsent(false); }} aria-pressed={mode === m}
                className={cn("relative rounded-xl border px-4 py-3 text-left transition-colors",
                  mode === m ? "border-primary bg-accent text-accent-foreground" : "bg-card hover:bg-muted")}>
                {m === "pay_now" && saving > 0 && (
                  <span className="absolute -top-2.5 right-3 rounded-full bg-success px-2 py-0.5 text-[10px] font-bold text-success-foreground shadow-sm">
                    Save {inrShort(saving)}
                  </span>
                )}
                <span className="block text-sm font-bold">{title}</span>
                <span className="block text-xs text-muted-foreground">{text}</span>
                <span className="mt-1.5 block text-base font-extrabold tabular-nums">
                  {inr(amount)}{m === "joining_now" && <span className="text-xs font-semibold text-muted-foreground"> now</span>}
                </span>
              </button>
            ))}
          </div>

          {mode === "pay_now" && (
            <div className="space-y-3">
              <div className="flex flex-col items-center gap-2 rounded-2xl border bg-muted/40 p-4">
                <UpiQr text={upiLink(UPI_ID, total, `LAS ${chosen.name}`)} size={180} />
                <p className="text-xl font-extrabold tabular-nums">{inr(total)}</p>
                <p className="text-xs text-muted-foreground">Scan with any UPI app. Pay to {UPI_ID}</p>
                <p className="text-xs text-muted-foreground">Sample QR for now: your BA confirms the payment.</p>
              </div>
              <Button className="h-11 w-full rounded-xl" disabled={request.isPending || !detailsDone} onClick={() => send("pay_now")}>
                <Icon name="check" /> {request.isPending ? "Sending…" : "I have completed the payment"}
              </Button>
            </div>
          )}

          {mode === "joining_now" && (
            <div className="space-y-3">
              <div className="flex flex-col items-center gap-2 rounded-2xl border bg-muted/40 p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Pay the joining fee now</p>
                <UpiQr text={upiLink(UPI_ID, current.now, `LAS joining fee`)} size={170} />
                <p className="text-xl font-extrabold tabular-nums">{inr(current.now)}</p>
                <p className="text-xs text-muted-foreground">Scan with any UPI app. Pay to {UPI_ID}</p>
                <p className="text-xs text-muted-foreground">Sample QR for now: your BA confirms the payment.</p>
              </div>
              <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5", consent && "border-primary bg-accent/50")}>
                <input type="checkbox" className="check mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span className="text-sm">
                  <span className="block font-semibold">Your consent</span>
                  <span className="block text-muted-foreground">
                    I have paid the joining fee, and I promise to pay the service charges of {inrShort(current.later)} later.
                  </span>
                </span>
              </label>
              <p className="text-xs text-muted-foreground">
                {yourBd} will confirm your joining fee and stand guarantor for the service charges. You can upload documents once they do.
              </p>
              <Button className="h-11 w-full rounded-xl" disabled={!consent || request.isPending || !detailsDone} onClick={() => send("joining_now")}>
                {request.isPending ? "Sending…" : "I have paid the joining fee · send to BA"}
              </Button>
            </div>
          )}

          {mode === "pay_later" && (
            <div className="space-y-3">
              <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5", consent && "border-primary bg-accent/50")}>
                <input type="checkbox" className="check mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span className="text-sm">
                  <span className="block font-semibold">Your consent</span>
                  <span className="block text-muted-foreground">I hereby promise to pay these service charges of {inrShort(total)}.</span>
                </span>
              </label>
              <p className="text-xs text-muted-foreground">
                {yourBd} will be asked to stand guarantor. You can upload documents once they confirm.
              </p>
              <Button className="h-11 w-full rounded-xl" disabled={!consent || request.isPending || !detailsDone} onClick={() => send("pay_later")}>
                {request.isPending ? "Sending…" : "Send guarantee request to BA"}
              </Button>
            </div>
          )}

          {mode && !detailsDone && (
            <p className="text-xs text-warning-foreground">Fill in the details above to continue.</p>
          )}
          {request.isError && (
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2.5 text-sm font-medium text-destructive">{request.error.message}</p>
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {blocked ? "A payment is being confirmed. You can choose a new service once it is done." : "Select a service to get started."}
            {pricing && ` Prices include ${gstText(pricing)}.`}
          </p>
          {pricing && !blocked && <SavingsHint pricing={pricing} />}
          <div className="max-h-[60vh] space-y-2.5 overflow-y-auto pr-1">
            {catalog.isPending && <p className="text-sm text-muted-foreground">Loading services…</p>}
            {catalog.isError && <p className="text-sm text-destructive">{catalog.error.message}</p>}
            {catalog.data && mainServices(catalog.data.services).map((s) => (
              <div key={s.code} className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4">
                <div className="min-w-0">
                  <ServiceInfo s={s} />
                  {s.external && <p className="mt-1 text-xs text-info-foreground">Documents and payment are handled on the partner portal.</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-2">
                  {catalog.data && <FeeTag prices={s.prices} pricing={catalog.data.pricing} compact />}
                  {taken(s.code) ? (
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                      <Icon name="check" className="h-3.5 w-3.5" /> Already opted
                    </span>
                  ) : s.external ? (
                    s.portal_url && (
                      <a href={s.portal_url} target="_blank" rel="noopener noreferrer"
                        className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
                        Continue on portal
                      </a>
                    )
                  ) : (
                    <Button size="sm" className="rounded-lg" disabled={blocked} onClick={() => setChosen(s)}>Opt in</Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Dialog>
  );
}

function ServiceInfo({ s }: { s: CatalogService }) {
  return (
    <div className="min-w-0">
      <p className="text-sm font-bold">{s.name}</p>
      {s.description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{s.description}</p>}
    </div>
  );
}
