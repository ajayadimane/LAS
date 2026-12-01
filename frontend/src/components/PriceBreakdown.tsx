import type { ReactNode } from "react";
import type { PaymentChoice, PriceInfo, Prices, Pricing } from "@/api/services";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { inr, inrShort } from "@/lib/format";
import { discountText, gstText, sumPrices } from "@/lib/pricing";

/**
 * Fees shown as fee + GST = total, with the Pay now discount where it
 * applies. Every figure comes priced from the middleware (see lib/pricing.ts).
 */

export interface PriceLine {
  key: string;
  label: string;
  price: PriceInfo;
  /** Small text under the label, e.g. "One-time, first payment only". */
  note?: string;
}

/** The lines at their fee, then subtotal, Pay now discount, GST and the total payable. */
export function PriceBreakdown({ lines, pricing, mode, split, saving, extra, className }: {
  lines: PriceLine[];
  pricing: Pricing;
  /** null: no mode chosen yet -- the full (Pay later) price is shown. */
  mode: PaymentChoice | null;
  /** The joining-fee-now split: what is collected by QR now and what is paid later. */
  split?: { now: number; later: number };
  /** What Pay now would save; hinted while no mode is chosen. */
  saving?: number;
  /** Extra rows under the lines (e.g. partner-portal services, struck out). */
  extra?: ReactNode;
  className?: string;
}) {
  const total = sumPrices(lines.map((l) => l.price));
  const off = discountText(pricing);
  return (
    <div className={cn("space-y-2.5", className)}>
      {lines.map((l) => (
        <Row key={l.key} label={l.label} note={l.note} amount={inr(l.price.fee)} />
      ))}
      {extra}
      <div className="space-y-2 border-t border-dashed pt-2.5">
        <Row label="Subtotal" amount={inr(total.fee)} muted />
        {total.discount > 0 && (
          <Row
            label={<span className="inline-flex items-center gap-1.5"><Icon name="check" className="h-3.5 w-3.5" /> Pay now discount ({off})</span>}
            amount={`− ${inr(total.discount)}`}
            className="text-success-foreground"
          />
        )}
        <Row label={gstText(pricing)} amount={`+ ${inr(total.gst)}`} muted />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/20 bg-accent px-4 py-3">
        <span>
          <span className="block text-sm font-semibold">Total payable</span>
          <span className="block text-[11px] text-muted-foreground">
            {mode === "pay_now" ? "Pay now price, incl. GST" : mode === "pay_later" ? "Pay later price, incl. GST"
              : mode === "joining_now" ? "Joining fee now, services later, incl. GST" : "Incl. GST"}
          </span>
        </span>
        <span className="text-xl font-extrabold tabular-nums text-accent-foreground">{inr(total.total)}</span>
      </div>
      {split && (
        <div className="grid grid-cols-2 gap-2">
          <SplitPart icon="qr" label="Pay now (joining fee)" amount={split.now} />
          <SplitPart icon="wallet" label="Pay later (services)" amount={split.later} />
        </div>
      )}
      {mode === null && !!saving && saving > 0 && <SavingsHint pricing={pricing} saving={saving} />}
    </div>
  );
}

/** "Pay now and save 10% on the service fees" -- shown before a mode is chosen. */
export function SavingsHint({ pricing, saving, className }: { pricing: Pricing; saving?: number; className?: string }) {
  const off = discountText(pricing);
  if (!off) return null;
  return (
    <p className={cn("flex items-start gap-2 rounded-xl border border-success-foreground/20 bg-success/60 px-3 py-2 text-xs font-medium text-success-foreground", className)}>
      <Icon name="info" className="mt-px h-3.5 w-3.5 shrink-0" />
      <span>
        Pay now and save {off}
        {pricing.pay_now_discount_on_joining_fee ? "" : " on the service fees"}
        {saving ? <> (<b>{inr(saving)}</b>)</> : null}.
      </span>
    </p>
  );
}

/**
 * A service's price on a card or list row: "₹1,000 + 18% GST", the total
 * with GST under it, and the Pay now price when there is a discount.
 */
export function FeeTag({ prices, pricing, compact, className }: {
  prices: Prices;
  pricing: Pricing;
  /** One line: "₹1,180 incl. GST". */
  compact?: boolean;
  className?: string;
}) {
  const full = prices.pay_later;
  const now = prices.pay_now;
  if (compact) {
    return (
      <span className={cn("text-right", className)}>
        <span className="block text-sm font-bold tabular-nums">{inrShort(full.total)}</span>
        <span className="block text-[11px] text-muted-foreground">incl. {gstText(pricing)}</span>
      </span>
    );
  }
  return (
    <span className={cn("flex flex-col items-end text-right", className)}>
      <span className="text-xl font-extrabold tabular-nums">{inrShort(full.fee)}</span>
      <span className="text-[11px] font-medium text-muted-foreground">
        + {gstText(pricing)} = <span className="font-semibold text-foreground tabular-nums">{inrShort(full.total)}</span>
      </span>
      {now.total < full.total && (
        <span className="mt-1 rounded-full border border-success-foreground/20 bg-success px-2 py-0.5 text-[11px] font-semibold text-success-foreground">
          Pay now {inrShort(now.total)}
        </span>
      )}
    </span>
  );
}

/** The amount on a Pay now / Pay later card, with the saving for Pay now. */
export function ModeAmount({ amount, saving }: { amount: number; saving?: number }) {
  return (
    <span className="flex flex-col items-end">
      <span className="text-sm font-extrabold tabular-nums">{inr(amount)}</span>
      {!!saving && saving > 0 && (
        <span className="mt-0.5 whitespace-nowrap rounded-full bg-success px-2 py-0.5 text-[10px] font-bold text-success-foreground">
          Save {inrShort(saving)}
        </span>
      )}
    </span>
  );
}

function SplitPart({ icon, label, amount }: { icon: "qr" | "wallet"; label: string; amount: number }) {
  return (
    <div className="rounded-xl border bg-card px-3 py-2">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
        <Icon name={icon} className="h-3.5 w-3.5" /> {label}
      </p>
      <p className="mt-0.5 text-base font-extrabold tabular-nums">{inr(amount)}</p>
    </div>
  );
}

function Row({ label, note, amount, muted, className }: {
  label: ReactNode; note?: string; amount: string; muted?: boolean; className?: string;
}) {
  return (
    <div className={cn("flex justify-between gap-3 text-sm", className)}>
      <span className={cn(!className && "text-muted-foreground")}>
        {label}
        {note && <span className="block text-[11px] text-muted-foreground">{note}</span>}
      </span>
      <span className={cn("shrink-0 tabular-nums", muted ? "" : "font-semibold")}>{amount}</span>
    </div>
  );
}
