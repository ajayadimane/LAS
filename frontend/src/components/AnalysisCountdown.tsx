import { useEffect, useState } from "react";
import { useCatalog } from "@/api/services";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";

/** Used until the catalog arrives, or from an older backend (DPR_REPORT_ETA_MINUTES). */
export const DEFAULT_REPORT_ETA_MINUTES = 30;

/** How long a DPR analysis usually takes, from the server's catalog. */
export const useReportEtaMinutes = (): number =>
  useCatalog().data?.report_eta_minutes ?? DEFAULT_REPORT_ETA_MINUTES;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Counts down from when this analysis started (the report's 403 `started_at`)
 * to the usual time it takes. Past that, it says the report is late but on its
 * way. The card around it keeps polling and replaces this once the report is in.
 */
export function AnalysisCountdown({ startedAt, className }: { startedAt: string; className?: string }) {
  const minutes = useReportEtaMinutes();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return null;
  const total = minutes * 60_000;
  // A browser clock slightly ahead of the server never shows more than the full time.
  const left = Math.min(total, Math.max(0, start + total - now));
  const overdue = left === 0;
  const done = Math.round(((total - left) / total) * 100);
  const secs = Math.ceil(left / 1000);

  return (
    <div className={cn("rounded-xl border border-primary/20 bg-accent/40 px-4 py-3", className)} role="status">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-card text-accent-foreground">
          <Icon name="clock" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {overdue ? "Taking a little longer than usual" : "Your report is being prepared"}
          </p>
          <p className="text-xs text-muted-foreground">
            {overdue
              ? "It will appear here as soon as it is ready. No need to stay on this page."
              : `Ready in about ${minutes} minutes. This page updates by itself; you can also come back later.`}
          </p>
        </div>
        {!overdue && (
          <span className="font-mono text-xl font-bold tabular-nums text-accent-foreground" aria-label={`${Math.ceil(secs / 60)} minutes left`}>
            {pad(Math.floor(secs / 60))}:{pad(secs % 60)}
          </span>
        )}
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border" aria-hidden="true">
        <div className={cn("h-full rounded-full bg-primary transition-[width] duration-1000", overdue && "animate-pulse")}
          style={{ width: `${overdue ? 100 : done}%` }} />
      </div>
    </div>
  );
}
