import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { useAnalysisCountdown } from "@/lib/reportState";

export { DEFAULT_REPORT_ETA_MINUTES, useReportEtaMinutes } from "@/lib/reportState";

/**
 * Counts down from when this analysis started (the report's 403 `started_at`)
 * to the usual time it takes. Past that, it says the report is late but on its
 * way. The card around it keeps polling and replaces this once the report is in.
 */
export function AnalysisCountdown({ startedAt, className }: { startedAt: string; className?: string }) {
  const countdown = useAnalysisCountdown(startedAt);
  if (!countdown) return null;
  const { minutes, overdue, percentDone: done, secondsLeft: secs, mmss } = countdown;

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
            {mmss}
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
