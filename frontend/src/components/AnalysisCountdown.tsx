import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";
import { useAnalysisCountdown } from "@/lib/reportState";

export { DEFAULT_REPORT_ETA_MINUTES, useReportEtaMinutes } from "@/lib/reportState";

/** "about 30 minutes", "about 48 hours", "about 4 days": whole hours and days,
 * rounded down, exactly as the backend's eta_text (app/services/eta.py). */
export const etaText = (minutes: number): string => {
  if (minutes < 120) return `about ${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  return hours <= 72 ? `about ${hours} hours` : `about ${Math.floor(hours / 24)} days`;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** 00:42 under an hour, 47:59:12 under three days, else "2d 05h". */
const clock = (secs: number): string => {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h === 0) return `${pad(m)}:${pad(s)}`;
  if (h < 72) return `${pad(h)}:${pad(m)}:${pad(s)}`;
  return `${Math.floor(h / 24)}d ${pad(h % 24)}h`;
};

export type ReportStage = "analysis" | "advisory";

/**
 * Counts down from when this analysis started (the report's 403 `started_at`)
 * to the usual time it takes. Past that, it says the report is late but on its
 * way. The card around it keeps polling and replaces this once the report is in.
 */
export function AnalysisCountdown({ startedAt, stage = "analysis", className }: {
  startedAt: string;
  /** "advisory": the AI analysis is done and an expert banker is reviewing it. */
  stage?: ReportStage;
  className?: string;
}) {
  const countdown = useAnalysisCountdown(startedAt);
  if (!countdown) return null;
  const { minutes, overdue, percentDone: done, secondsLeft: secs } = countdown;

  return (
    <div className={cn("rounded-xl border border-primary/20 bg-accent/40 px-4 py-3", className)} role="status">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-card text-accent-foreground">
          <Icon name="clock" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {overdue
              ? "Taking a little longer than usual"
              : stage === "advisory"
                ? "An expert banker is reviewing your report"
                : "Your report is being prepared"}
          </p>
          <p className="text-xs text-muted-foreground">
            {overdue
              ? "It will appear here as soon as it is ready. No need to stay on this page."
              : stage === "advisory"
                ? "You will get our analysis and the banker's opinion together, by email and here. You can close this page."
                : `Ready in ${etaText(minutes)}. This page updates by itself; you can also come back later.`}
          </p>
        </div>
        {!overdue && (
          <span className="font-mono text-xl font-bold tabular-nums text-accent-foreground" aria-label={`${Math.ceil(secs / 60)} minutes left`}>
            {clock(secs)}
          </span>
        )}
      </div>
      {stage === "advisory" && (
        <ol className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs" aria-label="Progress">
          <li className="flex items-center gap-1.5 font-semibold text-success-foreground">
            <Icon name="checkcircle" className="h-4 w-4" /> AI analysis done
          </li>
          <li className="flex items-center gap-1.5 font-semibold text-accent-foreground">
            <Icon name="usercheck" className="h-4 w-4" /> Expert banker review in progress
          </li>
        </ol>
      )}
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border" aria-hidden="true">
        <div className={cn("h-full rounded-full bg-primary transition-[width] duration-1000", overdue && "animate-pulse")}
          style={{ width: `${overdue ? 100 : done}%` }} />
      </div>
    </div>
  );
}
