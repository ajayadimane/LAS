import { forwardRef, type ReactNode } from "react";
import type { CustomerService, Pricing } from "@/api/services";
import { Button } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { inrShort } from "@/lib/format";
import { discountText, gstText } from "@/lib/pricing";

/**
 * "How it works": a step-by-step guide for a new customer, from choosing a
 * service to reading the report. The step the customer is on is worked out
 * from their services, so the guide also says what to do next.
 */

const key = (raw: string | null) => (raw ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");

/** 1-based step the customer is on: the earliest one any of their services still needs. */
export function currentGuideStep(services: CustomerService[]): number {
  const mine = services.filter((s) => (s.opted || s.requested) && !s.parent);
  if (mine.length === 0) return 1;
  if (mine.some((s) => s.requested)) return 3;
  if (mine.some((s) => !s.document || key(s.status) === "REJECTED")) return 4;
  if (mine.some((s) => key(s.status) !== "REPORT_READY")) return 5;
  return 6;
}

interface Step {
  title: string;
  icon: IconName;
  body: ReactNode;
  tip?: ReactNode;
  action?: ReactNode;
}

interface CustomerGuideProps {
  services: CustomerService[] | undefined;
  pricing: Pricing | undefined;
  /** Joining fee incl. GST, when the customer has not paid it yet. */
  joiningFee: number | null;
  open: boolean;
  onToggle: () => void;
  onChooseService: () => void;
  onShowMyServices: () => void;
}

export const CustomerGuide = forwardRef<HTMLElement, CustomerGuideProps>(function CustomerGuide(
  { services, pricing, joiningFee, open, onToggle, onChooseService, onShowMyServices },
  ref,
) {
  const current = services ? currentGuideStep(services) : 0;
  const off = pricing ? discountText(pricing) : null;
  const gst = pricing ? gstText(pricing) : "GST";

  const steps: Step[] = [
    {
      title: "Choose a service",
      icon: "listcheck",
      body: <>Pick a service from <b>Our Services</b> below. Each card shows the fee including {gst}. For DPR Analysis you will also be asked for the bank you want to apply to and the name of your project.</>,
      action: <Button size="sm" className="rounded-lg" onClick={onChooseService}><Icon name="plus" /> Choose a service</Button>,
    },
    {
      title: "Choose how to pay",
      icon: "rupee",
      body: (
        <ul className="space-y-1.5">
          <li><b>Pay now</b>: scan the UPI QR and pay the full amount{off ? <>, with <b>{off} off</b> the service fee</> : null}.</li>
          <li><b>Pay later</b>: your Business Associate stands guarantor and the service starts now. You pay the full amount later.</li>
          {joiningFee !== null && (
            <li><b>Joining fee now, services later</b>: on your first payment only, pay the joining fee now and the service fee later.</li>
          )}
        </ul>
      ),
      tip: joiningFee !== null
        ? <>A one-time joining fee of {inrShort(joiningFee)} (incl. {gst}) is added to your first payment.</>
        : undefined,
    },
    {
      title: "Wait for your Business Associate",
      icon: "usercheck",
      body: <>Your Business Associate confirms your payment, or approves your Pay later request. Until then the service shows <b>Waiting for BA</b> in <b>My services</b>.</>,
    },
    {
      title: "Upload your documents",
      icon: "cloudupload",
      body: <>Once confirmed, press <b>Upload</b> next to the service in <b>My services</b>. PDF, JPG or PNG files are accepted. If your documents are rejected, upload them again.</>,
      tip: "Documents are locked once they are approved.",
      action: <Button size="sm" variant="outline" className="rounded-lg" onClick={onShowMyServices}><Icon name="upload" /> Go to My services</Button>,
    },
    {
      title: "Track the progress",
      icon: "chartsearch",
      body: <>Each service moves through <b>Upload → Approval → Analysis → Report</b>. The progress bar and status in <b>My services</b> show where it is.</>,
    },
    {
      title: "View your report",
      icon: "report",
      body: <>When the status says <b>Report ready</b>, press <b>View report</b> to read and download it.</>,
      tip: "With Pay later, the report opens once your payment has been received.",
    },
  ];

  return (
    <section ref={ref} id="how-it-works" className="mt-6 scroll-mt-6 overflow-hidden rounded-2xl border border-primary/25 bg-card shadow-card">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 bg-gradient-to-r from-accent to-accent/30 px-5 py-4 text-left sm:px-7">
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-card text-accent-foreground">
            <Icon name="compass" className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-lg font-bold tracking-tight">How it works</span>
            <span className="block text-sm text-muted-foreground">
              {current > 0
                ? <>Step {current} of {steps.length}: {steps[current - 1].title}</>
                : "From choosing a service to getting your report, in six steps"}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-sm font-semibold text-primary">
          {open ? "Hide guide" : "Show guide"}
          <Icon name="chevron" className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
        </span>
      </button>

      {open && (
        <ol className="grid grid-cols-1 gap-3 border-t-2 border-primary/20 p-5 sm:p-7 md:grid-cols-2 xl:grid-cols-3">
          {steps.map((step, i) => {
            const n = i + 1;
            const done = n < current;
            const here = n === current;
            return (
              <li key={step.title} aria-current={here ? "step" : undefined}
                className={cn("flex flex-col rounded-xl border p-4",
                  here ? "border-primary bg-accent/60 ring-4 ring-primary/10" : done ? "bg-muted/40" : "bg-card")}>
                <div className="flex items-center gap-3">
                  <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold",
                    done || here ? "bg-primary text-primary-foreground" : "border bg-muted text-muted-foreground")}>
                    {done ? <Icon name="check" className="h-4 w-4" /> : n}
                  </span>
                  <span className="flex min-w-0 items-center gap-2 font-bold">
                    <Icon name={step.icon} className="h-4 w-4 shrink-0 text-primary" /> {step.title}
                  </span>
                  {here && <span className="ml-auto shrink-0 rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary-foreground">You are here</span>}
                  {done && <span className="ml-auto shrink-0 text-[10px] font-bold uppercase tracking-wider text-primary">Done</span>}
                </div>
                <div className="mt-2.5 text-sm leading-relaxed text-muted-foreground [&_b]:font-semibold [&_b]:text-foreground">{step.body}</div>
                {step.tip && (
                  <p className="mt-2.5 flex items-start gap-1.5 text-xs text-muted-foreground">
                    <Icon name="bulb" className="mt-px h-3.5 w-3.5 shrink-0 text-primary" /> {step.tip}
                  </p>
                )}
                {step.action && here && <div className="mt-auto pt-3">{step.action}</div>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
});
