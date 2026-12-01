import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";

/** Pay now / Pay later choice and consent checkboxes, shared by service
 * payment (pages/bd/ServicesPayment) and the report's follow-up orders. */

export function ModeCard({ active, disabled, onClick, title, text, icon, aside }: {
  active: boolean; disabled: boolean; onClick: () => void; title: string; text: string; icon: IconName;
  /** Right-hand side, e.g. the amount for this mode (PriceBreakdown's ModeAmount). */
  aside?: ReactNode;
}) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-pressed={active}
      className={cn("flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors disabled:opacity-60",
        active ? "border-primary bg-accent ring-1 ring-primary" : "bg-muted/30 hover:bg-muted/60")}>
      <span className={cn("mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2",
        active ? "border-primary" : "border-muted-foreground/50")} aria-hidden="true">
        {active && <span className="h-2 w-2 rounded-full bg-primary" />}
      </span>
      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
        active ? "bg-primary text-primary-foreground" : "border bg-card text-foreground")}>
        <Icon name={icon} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold">{title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{text}</span>
      </span>
      {aside && <span className="shrink-0">{aside}</span>}
    </button>
  );
}

export function Consent({ checked, disabled, onChange, children }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm">
      <input type="checkbox" className="check mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

