import { useState } from "react";
import { ApiError } from "@/api/client";
import type { PaymentMode } from "@/api/services";
import {
  correctedDprPath,
  useAuthorizeSubService,
  useDeclineSubService,
  useOrderSubService,
  useSubServices,
  useUploadRevisedDpr,
  type Scope,
  type SubServiceOffer,
  type SubServiceOrder,
  type SubServices,
} from "@/api/subServices";
import { DocumentPreview } from "@/components/DocumentPreview";
import { Consent, ModeCard } from "@/components/PaymentChoice";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Dropzone } from "@/components/ui/Dropzone";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Notice } from "@/components/ui/Notice";
import { StatusPill } from "@/components/ui/StatusPill";
import { UpiQr, upiLink } from "@/components/ui/UpiQr";
import { UPI_ID } from "@/data/catalog";
import { cn } from "@/lib/cn";
import { inrShort as inr } from "@/lib/format";

/**
 * "What's next?" under a ready report: DPR Reanalysis (upload the revised DPR,
 * get a new report version) and DPR Correction (the LAS team corrects the DPR).
 * Each is ordered and paid like a service; a customer's own order waits for
 * their BD. Shown by AnalysisReportCard (BD) and CustomerAnalysisReport.
 */

const KIND_ICON: Record<SubServiceOffer["kind"], IconName> = { reanalysis: "history", correction: "pencil" };

/** Due codes (in /dues) of reanalysis orders for `parentCode` the customer has not paid for:
 * while one is owed, the report's latest version is locked like the original. */
export function reanalysisDueCodes(data: SubServices | undefined, parentCode: string): string[] {
  if (!data) return [];
  const codes = new Set(data.offers.filter((o) => o.parent === parentCode && o.kind === "reanalysis").map((o) => o.code));
  return data.orders.filter((o) => codes.has(o.code) && o.payment_due).map((o) => `${o.code}#${o.order_id}`);
}

export function SubServicesPanel({ scope, parentCode }: { scope: Scope; parentCode: string }) {
  const query = useSubServices(scope);
  const offers = query.data?.offers.filter((o) => o.parent === parentCode) ?? [];
  if (query.isError) {
    // Say why, rather than silently leaving the follow-ups out.
    return (
      <Notice tone="warning" className="mt-6">
        <p>Reanalysis and correction can't be ordered right now: {query.error.message}</p>
        <Button size="sm" variant="outline" className="mt-2 rounded-lg" onClick={() => void query.refetch()}>Try again</Button>
      </Notice>
    );
  }
  if (!query.data?.available || offers.length === 0) return null;

  return (
    <section className="mt-6" aria-labelledby="whats-next">
      <div className="flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Icon name="sparkle" className="h-4 w-4" />
        </span>
        <div>
          <h3 id="whats-next" className="font-bold">What's next?</h3>
          <p className="text-xs text-muted-foreground">
            {scope.viewer === "bd" ? "Follow-ups the customer can take on this report." : "Follow-ups you can take on this report."}
          </p>
        </div>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {offers.map((offer) => (
          <OfferCard key={offer.code} scope={scope} offer={offer}
            last={query.data!.orders.find((o) => o.code === offer.code && o.status === "COMPLETED") ?? null} />
        ))}
      </div>
    </section>
  );
}

function OfferCard({ scope, offer, last }: { scope: Scope; offer: SubServiceOffer; last: SubServiceOrder | null }) {
  const [ordering, setOrdering] = useState(false);
  const open = offer.open_order;
  const bd = scope.viewer === "bd";

  return (
    <div className={cn("flex flex-col rounded-2xl border p-4", open ? "border-primary/30 bg-accent/30" : "bg-card")}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-card text-accent-foreground">
            <Icon name={KIND_ICON[offer.kind]} className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="font-bold">{offer.name}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{offer.description}</p>
          </div>
        </div>
        <p className="shrink-0 text-lg font-extrabold tabular-nums">{inr(offer.fee)}</p>
      </div>

      <div className="mt-4 flex-1 space-y-3">
        {open ? <OpenOrder scope={scope} order={open} /> : last && <Completed scope={scope} order={last} />}
      </div>

      {!open && (
        <Button variant={last ? "outline-primary" : "default"} className="mt-4 h-10 w-full rounded-xl" onClick={() => setOrdering(true)}>
          <Icon name="plus" /> {last ? "Order again" : bd ? `Order ${offer.name}` : `Request ${offer.name}`}
        </Button>
      )}
      {ordering && <OrderDialog scope={scope} offer={offer} onClose={() => setOrdering(false)} />}
    </div>
  );
}

/** What an order in progress needs, or is waiting for. */
function OpenOrder({ scope, order }: { scope: Scope; order: SubServiceOrder }) {
  const bd = scope.viewer === "bd";
  const mode = order.mode === "pay_later" ? "Pay later" : "Pay now";
  switch (order.status) {
    case "AWAITING_BD":
      return bd ? <Authorize scope={scope} order={order} /> : (
        <Waiting icon="clock" tone="warning" title="Waiting for your BD">
          {order.mode === "pay_later" ? "Your BD is asked to stand guarantor." : "Your BD confirms your payment arrived."}
        </Waiting>
      );
    case "PROCESSING":
      return (
        <Waiting icon="alert" tone="warning" title="Payment being confirmed">
          Its result was not confirmed. Do not pay again: contact support to reconcile it first.
        </Waiting>
      );
    case "PAID":
      return <UploadRevised scope={scope} order={order} />;
    case "ANALYSING":
      return (
        <Waiting icon="chartsearch" tone="info" title="Analysing the revised DPR" spin>
          {order.file_name} · The new report version appears above once it is ready.
        </Waiting>
      );
    case "IN_PROGRESS":
      return (
        <Waiting icon="pencil" tone="info" title="Our team is correcting the DPR">
          Paid · {mode}. {bd ? "You and the customer are emailed" : "You are emailed"} when the corrected DPR is ready.
        </Waiting>
      );
    default:
      return null;
  }
}

function Completed({ scope, order }: { scope: Scope; order: SubServiceOrder }) {
  const [previewing, setPreviewing] = useState(false);
  const locked = order.payment_due;
  if (order.kind === "reanalysis") {
    return (
      <Waiting icon={locked ? "lock" : "checkcircle"} tone={locked ? "warning" : "success"} title="Reanalysis complete">
        {locked ? "The new version opens once the customer has paid." : "The report above shows the latest version."}
      </Waiting>
    );
  }
  return (
    <div className="space-y-2">
      <Waiting icon={locked ? "lock" : "checkcircle"} tone={locked ? "warning" : "success"} title="Corrected DPR ready">
        {locked ? "It opens once the customer has paid." : order.file_name}
      </Waiting>
      {order.can_download && (
        <>
          <Button size="sm" variant="outline-primary" className="w-full rounded-lg" onClick={() => setPreviewing(true)}>
            <Icon name="download" /> View / download corrected DPR
          </Button>
          <DocumentPreview path={previewing ? correctedDprPath(scope, order.order_id) : null}
            name={order.file_name ?? "corrected-dpr.pdf"} onClose={() => setPreviewing(false)} />
        </>
      )}
    </div>
  );
}

function Waiting({ icon, tone, title, spin, children }: {
  icon: IconName; tone: "warning" | "info" | "success"; title: string; spin?: boolean; children: React.ReactNode;
}) {
  const tones = {
    warning: "border-warning-foreground/20 bg-warning/40 text-warning-foreground",
    info: "border-info-foreground/15 bg-info/50 text-info-foreground",
    success: "border-success-foreground/20 bg-success/50 text-accent-foreground",
  };
  return (
    <div className={cn("flex items-start gap-2.5 rounded-xl border px-3 py-2.5", tones[tone])}>
      {spin
        ? <span className="mt-0.5 h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
        : <Icon name={icon} className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0 text-xs">
        <p className="text-sm font-bold">{title}</p>
        <p className="mt-0.5 break-words opacity-90">{children}</p>
      </div>
    </div>
  );
}

function UploadRevised({ scope, order }: { scope: Scope; order: SubServiceOrder }) {
  const upload = useUploadRevisedDpr(scope);
  return (
    <div className="space-y-2">
      {order.analysis_failed && (
        <Notice tone="warning" className="mt-0">The last upload could not be analysed. Upload the revised DPR again.</Notice>
      )}
      <Dropzone title="Drop the revised DPR here" busy={upload.isPending}
        error={upload.isError ? upload.error.message : null}
        onFile={(file) => upload.mutate({ orderId: order.order_id, file })} />
    </div>
  );
}

/** The BD approves (or declines) the customer's own order. */
function Authorize({ scope, order }: { scope: Scope; order: SubServiceOrder }) {
  const authorize = useAuthorizeSubService(scope);
  const decline = useDeclineSubService(scope);
  const [guarantee, setGuarantee] = useState(false);
  const later = order.mode === "pay_later";
  const busy = authorize.isPending || decline.isPending;
  const error = authorize.error ?? decline.error;
  return (
    <div className="space-y-3 rounded-xl border border-warning-foreground/20 bg-warning/30 p-3">
      <StatusPill tone="warning" icon="alertcircle">Customer request · {later ? "Pay later" : "Pay now"}</StatusPill>
      {later ? (
        <Consent checked={guarantee} disabled={busy} onChange={setGuarantee}>
          I know the customer, and I stand as guarantor for this fee of {inr(order.amount)}.
        </Consent>
      ) : (
        <p className="text-xs text-muted-foreground">Authorize once you have confirmed the customer's QR payment arrived.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="rounded-lg" disabled={busy || (later && !guarantee)}
          onClick={() => authorize.mutate({ orderId: order.order_id, bdConsent: guarantee })}>
          <Icon name="check" /> {authorize.isPending ? "Authorizing…" : later ? "Authorize & stand guarantor" : "Payment received"}
        </Button>
        <Button size="sm" variant="outline" className="rounded-lg" disabled={busy} onClick={() => decline.mutate(order.order_id)}>
          {decline.isPending ? "Declining…" : "Decline"}
        </Button>
      </div>
      {error && <PayError error={error} />}
    </div>
  );
}

function OrderDialog({ scope, offer, onClose }: { scope: Scope; offer: SubServiceOffer; onClose: () => void }) {
  const order = useOrderSubService(scope);
  const bd = scope.viewer === "bd";
  const [mode, setMode] = useState<PaymentMode>("pay_now");
  const [bdConsent, setBdConsent] = useState(false);
  const [customerConsent, setCustomerConsent] = useState(false);
  const busy = order.isPending;
  const consented = bd ? bdConsent && customerConsent : customerConsent;

  const submit = () =>
    order.mutate(
      { code: offer.code, mode, bd_consent: bd && bdConsent, customer_consent: customerConsent },
      { onSuccess: onClose },
    );

  return (
    <Dialog open onClose={busy ? () => undefined : onClose} title={`${bd ? "Order" : "Request"} ${offer.name}`}>
      <div className="flex items-center justify-between rounded-xl bg-muted/50 px-4 py-3">
        <span className="text-sm text-muted-foreground">Fee · no joining fee</span>
        <span className="text-xl font-extrabold tabular-nums">{inr(offer.fee)}</span>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{offer.description}</p>

      <div className="mt-4 space-y-3">
        <ModeCard active={mode === "pay_now"} disabled={busy} onClick={() => setMode("pay_now")} icon="qr"
          title="Pay now" text={bd ? "Customer scans a UPI QR and pays the fee." : "Pay by UPI QR."} />
        <ModeCard active={mode === "pay_later"} disabled={busy} onClick={() => setMode("pay_later")} icon="wallet"
          title="Pay later" text={bd ? "LAS pays from the pool now; the customer repays later." : "Your BD stands guarantor."} />
      </div>

      {mode === "pay_now" ? (
        <div className="mt-4 flex flex-col items-center gap-2 rounded-xl bg-muted/50 p-4 text-center">
          <UpiQr text={upiLink(UPI_ID, offer.fee, `LAS ${offer.name}`)} size={160} />
          <p className="text-sm font-semibold">{inr(offer.fee)} to {UPI_ID}</p>
          <p className="text-xs text-muted-foreground">
            {bd ? "Sample QR for now: no real payment is collected yet." : "Sample QR for now: your BD confirms the payment."}
          </p>
          <Button className="mt-1 w-full rounded-xl" disabled={busy} onClick={submit}>
            <Icon name="check" /> {busy ? "Sending…" : bd ? "Payment received" : "I have completed the payment"}
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-3 rounded-xl bg-muted/50 p-4">
          {bd && (
            <Consent checked={bdConsent} disabled={busy} onChange={setBdConsent}>
              I know the customer, and I stand as guarantor for this fee of {inr(offer.fee)}.
            </Consent>
          )}
          <Consent checked={customerConsent} disabled={busy} onChange={setCustomerConsent}>
            {bd ? `The customer has promised to pay this fee of ${inr(offer.fee)}.` : `I hereby promise to pay this fee of ${inr(offer.fee)}.`}
          </Consent>
          <p className="text-xs text-muted-foreground">
            {bd ? "Its result stays locked until you confirm the customer has paid you." : "Your BD will be asked to stand guarantor."}
          </p>
          <Button className="w-full rounded-xl" disabled={busy || !consented} onClick={submit}>
            {busy ? "Processing…" : bd ? `Confirm pay later (${inr(offer.fee)})` : "Send guarantee request to BD"}
          </Button>
        </div>
      )}
      {order.isError && <div className="mt-3"><PayError error={order.error} /></div>}
    </Dialog>
  );
}

function PayError({ error }: { error: Error }) {
  const unknown = error instanceof ApiError && error.code === "PAYMENT_OUTCOME_UNKNOWN";
  return (
    <Notice tone={unknown ? "warning" : "error"} className="mt-0">
      <p>{error.message}</p>
    </Notice>
  );
}
