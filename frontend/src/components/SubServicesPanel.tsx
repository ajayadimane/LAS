import { useState } from "react";
import { followUpStage, type FollowUpStage as Stage } from "@/lib/serviceProgress";
import { ApiError } from "@/api/client";
import {
  useMyDues,
  useMyServiceReportSummary,
  useMyServices,
  useRequestServices,
  useUploadMyDocumentForAnalysis,
} from "@/api/customer";
import { analysisFailed } from "@/api/reportLock";
import {
  documentPath,
  dueCode,
  useAuthorize,
  useCatalog,
  useCustomerDues,
  useCustomerServices,
  useDecline,
  usePayment,
  useServiceReportSummary,
  useUploadDocument,
  type CustomerService,
  type PaymentMode,
} from "@/api/services";
import { DocumentPreview } from "@/components/DocumentPreview";
import { Consent, ModeCard } from "@/components/PaymentChoice";
import { FeeTag, ModeAmount, PriceBreakdown } from "@/components/PriceBreakdown";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Dropzone } from "@/components/ui/Dropzone";
import { DPR_CHECKING } from "@/lib/uploads";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Notice } from "@/components/ui/Notice";
import { StatusPill } from "@/components/ui/StatusPill";
import { UpiQr, upiLink } from "@/components/ui/UpiQr";
import { UPI_ID } from "@/data/catalog";
import { cn } from "@/lib/cn";
import { inrShort as inr } from "@/lib/format";
import { paidMode } from "@/lib/pricing";
import { uploadErrorText, useNameMismatchFlow } from "@/lib/dprMismatch";
import { DprMismatchDialog } from "@/components/DprMismatchDialog";

/**
 * Report follow-ups, on the Services & Payments page (user, 2026-12-01): for
 * a ready report, its follow-ups -- DPR Reanalysis (upload
 * the revised DPR; it gets its own report card) and DPR Correction (the LAS team
 * delivers the corrected DPR). They are services in iWallet like any other
 * (status, payment, mode, document, round), so this uses the same calls as
 * service payment; each order is a round and can be repeated once done.
 * Shown via FollowUpServices by ServicesPayment (BD) and CustomerHome (customer).
 */

export type Scope = { viewer: "bd"; bdId: string; personId: string } | { viewer: "customer" };

const KIND_ICON: Record<"reanalysis" | "correction", IconName> = { reanalysis: "history", correction: "pencil" };
const is = (value: string | null, expected: string) => (value ?? "").trim().toLowerCase() === expected.toLowerCase();

/** One panel per service that has follow-ups (DPR Analysis); each shows only once its report is ready. */
export function FollowUpServices({ scope, services }: { scope: Scope; services: CustomerService[] }) {
  const parents = services.filter((p) => !p.parent && services.some((s) => s.parent === p.code));
  return <>{parents.map((p) => <SubServicesPanel key={p.code} scope={scope} parent={p} />)}</>;
}

export function SubServicesPanel({ scope, parent }: { scope: Scope; parent: CustomerService }) {
  return scope.viewer === "bd" ? <BdPanel scope={scope} parent={parent} /> : <CustomerPanel scope={scope} parent={parent} />;
}

function BdPanel({ scope, parent }: { scope: Extract<Scope, { viewer: "bd" }>; parent: CustomerService }) {
  const services = useCustomerServices(scope.bdId, scope.personId);
  const dues = useCustomerDues(scope.bdId, scope.personId);
  return <Panel scope={scope} parent={parent} services={services.data?.services} owed={dues.data?.dues.map((d) => d.code)}
    error={services.error} retry={() => void services.refetch()} />;
}

function CustomerPanel({ scope, parent }: { scope: Scope; parent: CustomerService }) {
  const services = useMyServices();
  const dues = useMyDues();
  return <Panel scope={scope} parent={parent} services={services.data?.services} owed={dues.data?.dues.map((d) => d.code)}
    error={services.error} retry={() => void services.refetch()} />;
}

function Panel({ scope, parent, services, owed, error, retry }: {
  scope: Scope; parent: CustomerService; services: CustomerService[] | undefined; owed: string[] | undefined;
  error: Error | null; retry: () => void;
}) {
  const followUps = services?.filter((s) => s.parent === parent.code) ?? [];
  if (error) {
    return (
      <Notice tone="warning" className="mt-6">
        <p>Reanalysis and correction can't be shown right now: {error.message}</p>
        <Button size="sm" variant="outline" className="mt-2 rounded-lg" onClick={retry}>Try again</Button>
      </Notice>
    );
  }
  if (!is(parent.status, "Report ready") || followUps.length === 0) return null;

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-primary/25 bg-card shadow-card" aria-labelledby={`whats-next-${parent.code}`}>
      <div className="flex items-center gap-2.5 border-b-2 border-primary/20 bg-gradient-to-r from-accent to-accent/30 px-4 py-3.5 sm:px-5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-primary/15 bg-card text-accent-foreground">
          <Icon name="sparkle" className="h-4 w-4" />
        </span>
        <div>
          <h3 id={`whats-next-${parent.code}`} className="font-bold">What's next after {parent.name}?</h3>
          <p className="text-xs text-muted-foreground">
            {scope.viewer === "bd"
              ? `The ${parent.name} report is ready. Follow-ups the customer can take on it.`
              : `Your ${parent.name} report is ready. Follow-ups you can take on it.`}
          </p>
        </div>
      </div>
      <div className="grid gap-4 bg-muted/30 p-4 sm:p-5 md:grid-cols-2">
        {followUps.map((s) => <FollowUpCard key={s.code} scope={scope} service={s} owed={owed?.includes(dueCode(s)) ?? false} />)}
      </div>
    </section>
  );
}

const stageOf = followUpStage;

function FollowUpCard({ scope, service, owed }: { scope: Scope; service: CustomerService; owed: boolean }) {
  const catalog = useCatalog();
  const [ordering, setOrdering] = useState(false);
  const description = catalog.data?.services.find((c) => c.code === service.code)?.description;
  const stage = stageOf(service);
  const canOrder = stage === "none" || stage === "done";
  const bd = scope.viewer === "bd";

  return (
    <div className={cn("flex flex-col rounded-2xl border border-l-4 bg-card p-4 shadow-card", canOrder ? "border-l-primary/50" : "border-l-primary")}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-card text-accent-foreground">
            <Icon name={KIND_ICON[service.follow_up ?? "reanalysis"]} className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="font-bold">
              {service.name}
              {!!service.round && service.round > 1 && (
                <span className="ml-1.5 text-xs font-semibold text-muted-foreground">Round {service.round}</span>
              )}
            </p>
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {catalog.data && <FeeTag prices={service.prices} pricing={catalog.data.pricing} className="shrink-0" />}
      </div>

      <div className="mt-4 flex-1 space-y-3">
        <StageView scope={scope} service={service} stage={stage} owed={owed} />
      </div>

      {canOrder && (
        <>
          <Button variant={stage === "done" ? "outline-primary" : "default"} className="mt-4 h-10 w-full rounded-xl"
            disabled={owed} onClick={() => setOrdering(true)}>
            <Icon name="plus" /> {stage === "done" ? "Order again" : bd ? `Order ${service.name}` : `Request ${service.name}`}
          </Button>
          {owed && <p className="mt-1.5 text-center text-xs text-muted-foreground">Available again once the last one is paid.</p>}
        </>
      )}
      {ordering && <OrderDialog scope={scope} service={service} onClose={() => setOrdering(false)} />}
    </div>
  );
}

function StageView({ scope, service, stage, owed }: { scope: Scope; service: CustomerService; stage: Stage; owed: boolean }) {
  const bd = scope.viewer === "bd";
  const mode = is(service.payment_mode, "Pay later") ? "Pay later" : "Pay now";
  switch (stage) {
    case "requested":
      return scope.viewer === "bd" ? <Authorize scope={scope} service={service} /> : (
        <Waiting icon="clock" tone="warning" title="Waiting for your BA">
          {mode === "Pay later" ? "Your BA is asked to stand guarantor." : "Your BA confirms your payment arrived."}
        </Waiting>
      );
    case "processing":
      return (
        <Waiting icon="alert" tone="warning" title="Payment being confirmed">
          Its result was not confirmed. Do not pay again: contact support to reconcile it first.
        </Waiting>
      );
    case "awaiting-dpr":
      return <UploadRevised scope={scope} code={service.code} />;
    case "analysing":
      return <Analysing scope={scope} service={service} />;
    case "correcting":
      return (
        <Waiting icon="pencil" tone="info" title="Our team is correcting the DPR">
          Paid · {mode}. {bd ? "You and the customer are emailed" : "You are emailed"} when the corrected DPR is ready.
        </Waiting>
      );
    case "done":
      return <Done scope={scope} service={service} owed={owed} />;
    default:
      return null;
  }
}

/** The iWallet status says "Docs uploaded" until the report is written back,
 * so whether the analysis is still running or has failed comes from the run
 * itself (the report summary's 403 status). */
function Analysing({ scope, service }: { scope: Scope; service: CustomerService }) {
  return scope.viewer === "bd"
    ? <BdAnalysing bdId={scope.bdId} personId={scope.personId} service={service} />
    : <MyAnalysing service={service} />;
}

function BdAnalysing({ bdId, personId, service }: { bdId: string; personId: string; service: CustomerService }) {
  const summary = useServiceReportSummary(bdId, personId, service.code, true);
  return <AnalysingView scope={{ viewer: "bd", bdId, personId }} service={service} failed={analysisFailed(summary.error)} />;
}

function MyAnalysing({ service }: { service: CustomerService }) {
  const summary = useMyServiceReportSummary(service.code, true);
  return <AnalysingView scope={{ viewer: "customer" }} service={service} failed={analysisFailed(summary.error)} />;
}

function AnalysingView({ scope, service, failed }: { scope: Scope; service: CustomerService; failed: boolean }) {
  if (!failed) {
    return (
      <Waiting icon="chartsearch" tone="info" title="Analysing the revised DPR" spin>
        {service.document?.name} · Its report appears as its own card once ready.
      </Waiting>
    );
  }
  return (
    <div className="space-y-3">
      <Waiting icon="alert" tone="warning" title="The analysis could not be completed">
        {service.document?.name} · Upload it again to retry. If it fails again, contact support.
      </Waiting>
      <UploadRevised scope={scope} code={service.code} />
    </div>
  );
}

function Done({ scope, service, owed }: { scope: Scope; service: CustomerService; owed: boolean }) {
  const [previewing, setPreviewing] = useState(false);
  if (service.follow_up !== "correction") {
    return (
      <Waiting icon={owed ? "lock" : "checkcircle"} tone={owed ? "warning" : "success"} title="Reanalysis complete">
        {owed ? "Its report opens once the customer has paid." : "See the DPR Reanalysis report card."}
      </Waiting>
    );
  }
  const path = scope.viewer === "bd"
    ? documentPath(scope.bdId, scope.personId, service.code)
    : `customer/services/${encodeURIComponent(service.code)}/document`;
  return (
    <div className="space-y-2">
      <Waiting icon={owed ? "lock" : "checkcircle"} tone={owed ? "warning" : "success"} title="Corrected DPR ready">
        {owed ? "It opens once the customer has paid." : service.document?.name}
      </Waiting>
      {!owed && service.document && (
        <>
          <Button size="sm" variant="outline-primary" className="w-full rounded-lg" onClick={() => setPreviewing(true)}>
            <Icon name="download" /> View / download corrected DPR
          </Button>
          <DocumentPreview path={previewing ? path : null} name={service.document.name} onClose={() => setPreviewing(false)} />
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

function UploadRevised({ scope, code }: { scope: Scope; code: string }) {
  return scope.viewer === "bd" ? <BdUpload bdId={scope.bdId} personId={scope.personId} code={code} /> : <MyUpload code={code} />;
}

function BdUpload({ bdId, personId, code }: { bdId: string; personId: string; code: string }) {
  const upload = useUploadDocument(bdId, personId);
  const mismatch = useNameMismatchFlow();
  const send = (file: File, acceptNameMismatch = false) =>
    upload.mutate({ code, file, acceptNameMismatch }, { onSuccess: mismatch.close, onError: (e) => { mismatch.catch(file, e); } });
  return (
    <>
      <Dropzone title="Drop the revised DPR here" busy={upload.isPending} busyLabel={DPR_CHECKING}
        error={uploadErrorText(upload)} onFile={(file) => send(file)} />
      <DprMismatchDialog flow={mismatch} busy={upload.isPending} bd={{ bdId, personId }}
        onProceed={() => mismatch.pending && send(mismatch.pending.file, true)} />
    </>
  );
}

function MyUpload({ code }: { code: string }) {
  const upload = useUploadMyDocumentForAnalysis();
  const mismatch = useNameMismatchFlow();
  const send = (file: File, acceptNameMismatch = false) =>
    upload.mutate({ code, file, acceptNameMismatch }, { onSuccess: mismatch.close, onError: (e) => { mismatch.catch(file, e); } });
  return (
    <>
      <Dropzone title="Drop the revised DPR here" busy={upload.isPending} busyLabel={DPR_CHECKING}
        error={uploadErrorText(upload)} onFile={(file) => send(file)} />
      <DprMismatchDialog flow={mismatch} busy={upload.isPending}
        onProceed={() => mismatch.pending && send(mismatch.pending.file, true)} />
    </>
  );
}

/** The BD approves (or declines) the customer's own request. */
function Authorize({ scope, service }: { scope: Extract<Scope, { viewer: "bd" }>; service: CustomerService }) {
  const authorize = useAuthorize(scope.bdId, scope.personId);
  const decline = useDecline(scope.bdId, scope.personId);
  const [guarantee, setGuarantee] = useState(false);
  const later = is(service.payment_mode, "Pay later");
  const fee = service.prices[paidMode(service.payment_mode)].total;
  const busy = authorize.isPending || decline.isPending;
  const error = authorize.error ?? decline.error;
  return (
    <div className="space-y-3 rounded-xl border border-warning-foreground/20 bg-warning/30 p-3">
      <StatusPill tone="warning" icon="alertcircle">Customer request · {later ? "Pay later" : "Pay now"}</StatusPill>
      {later ? (
        <Consent checked={guarantee} disabled={busy} onChange={setGuarantee}>
          I know the customer, and I stand as guarantor for this fee of {inr(fee)} (incl. GST).
        </Consent>
      ) : (
        <p className="text-xs text-muted-foreground">Authorize once you have confirmed the customer's QR payment arrived.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="rounded-lg" disabled={busy || (later && !guarantee)}
          onClick={() => authorize.mutate({ code: service.code, bdConsent: guarantee })}>
          <Icon name="check" /> {authorize.isPending ? "Authorizing…" : later ? "Authorize & stand guarantor" : "Payment received"}
        </Button>
        <Button size="sm" variant="outline" className="rounded-lg" disabled={busy} onClick={() => decline.mutate(service.code)}>
          {decline.isPending ? "Declining…" : "Decline"}
        </Button>
      </div>
      {error && <PayError error={error} />}
    </div>
  );
}

function OrderDialog({ scope, service, onClose }: { scope: Scope; service: CustomerService; onClose: () => void }) {
  return scope.viewer === "bd"
    ? <BdOrder bdId={scope.bdId} personId={scope.personId} service={service} onClose={onClose} />
    : <MyOrder service={service} onClose={onClose} />;
}

function BdOrder({ bdId, personId, service, onClose }: { bdId: string; personId: string; service: CustomerService; onClose: () => void }) {
  const pay = usePayment(bdId, personId);
  return (
    <OrderForm bd service={service} busy={pay.isPending} error={pay.error} onClose={onClose}
      submit={(mode, bdConsent, customerConsent) =>
        pay.mutate({ services: [service.code], mode, bd_consent: bdConsent, customer_consent: customerConsent }, { onSuccess: onClose })} />
  );
}

function MyOrder({ service, onClose }: { service: CustomerService; onClose: () => void }) {
  const request = useRequestServices();
  return (
    <OrderForm bd={false} service={service} busy={request.isPending} error={request.error} onClose={onClose}
      submit={(mode, _bd, customerConsent) =>
        request.mutate({ services: [service.code], mode, customer_consent: customerConsent }, { onSuccess: onClose })} />
  );
}

function OrderForm({ bd, service, busy, error, onClose, submit }: {
  bd: boolean; service: CustomerService; busy: boolean; error: Error | null; onClose: () => void;
  submit: (mode: PaymentMode, bdConsent: boolean, customerConsent: boolean) => void;
}) {
  const catalog = useCatalog();
  const [mode, setMode] = useState<PaymentMode>("pay_now");
  const [bdConsent, setBdConsent] = useState(false);
  const [customerConsent, setCustomerConsent] = useState(false);
  const consented = bd ? bdConsent && customerConsent : customerConsent;
  // A follow-up never carries the joining fee.
  const fee = service.prices[mode].total;
  const saving = service.prices.pay_later.total - service.prices.pay_now.total;
  const go = () => submit(mode, bd && bdConsent, customerConsent);

  return (
    <Dialog open onClose={busy ? () => undefined : onClose} title={`${bd ? "Order" : "Request"} ${service.name}`}>
      {catalog.data ? (
        <PriceBreakdown className="rounded-xl bg-muted/50 px-4 py-3" pricing={catalog.data.pricing} mode={mode}
          lines={[{ key: service.code, label: service.name, note: "No joining fee", price: service.prices[mode] }]} />
      ) : (
        <div className="flex items-center justify-between rounded-xl bg-muted/50 px-4 py-3">
          <span className="text-sm text-muted-foreground">Fee incl. GST · no joining fee</span>
          <span className="text-xl font-extrabold tabular-nums">{inr(fee)}</span>
        </div>
      )}

      <div className="mt-4 space-y-3">
        <ModeCard active={mode === "pay_now"} disabled={busy} onClick={() => setMode("pay_now")} icon="qr"
          title="Pay now" text={bd ? "Customer scans a UPI QR and pays at the discounted price." : "Pay by UPI QR, at the discounted price."}
          aside={<ModeAmount amount={service.prices.pay_now.total} saving={saving} />} />
        <ModeCard active={mode === "pay_later"} disabled={busy} onClick={() => setMode("pay_later")} icon="wallet"
          title="Pay later" text={bd ? "LAS pays from the pool now; the customer repays the full amount later." : "Your BA stands guarantor; full amount."}
          aside={<ModeAmount amount={service.prices.pay_later.total} />} />
      </div>

      {mode === "pay_now" ? (
        <div className="mt-4 flex flex-col items-center gap-2 rounded-xl bg-muted/50 p-4 text-center">
          <UpiQr text={upiLink(UPI_ID, fee, `LAS ${service.name}`)} size={160} />
          <p className="text-sm font-semibold">{inr(fee)} to {UPI_ID}</p>
          <p className="text-xs text-muted-foreground">
            {bd ? "Sample QR for now: no real payment is collected yet." : "Sample QR for now: your BA confirms the payment."}
          </p>
          <Button className="mt-1 w-full rounded-xl" disabled={busy} onClick={go}>
            <Icon name="check" /> {busy ? "Sending…" : bd ? "Payment received" : "I have completed the payment"}
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-3 rounded-xl bg-muted/50 p-4">
          {bd && (
            <Consent checked={bdConsent} disabled={busy} onChange={setBdConsent}>
              I know the customer, and I stand as guarantor for this fee of {inr(fee)}.
            </Consent>
          )}
          <Consent checked={customerConsent} disabled={busy} onChange={setCustomerConsent}>
            {bd ? `The customer has promised to pay this fee of ${inr(fee)}.` : `I hereby promise to pay this fee of ${inr(fee)}.`}
          </Consent>
          <p className="text-xs text-muted-foreground">
            {bd ? "Its result stays locked until you confirm the customer has paid you." : "Your BA will be asked to stand guarantor."}
          </p>
          <Button className="w-full rounded-xl" disabled={busy || !consented} onClick={go}>
            {busy ? "Processing…" : bd ? `Confirm pay later (${inr(fee)})` : "Send guarantee request to BA"}
          </Button>
        </div>
      )}
      {error && <div className="mt-3"><PayError error={error} /></div>}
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
