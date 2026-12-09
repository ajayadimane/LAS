import type { ReactNode } from "react";
import { ApiError } from "@/api/client";

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="m-center">
      <div className="m-spinner" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

export function errorText(error: unknown, fallback = "Something went wrong.") {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  return fallback;
}

export function ErrorState({ error, onRetry, title = "Couldn't load this" }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div className="m-center" role="alert">
      <b style={{ color: "#111827" }}>{title}</b>
      <span>{errorText(error)}</span>
      {onRetry && (
        <button type="button" className="m-retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Marks a control whose backend does not exist yet (user, 2026-12-08). */
export function Soon({ children = "Coming soon" }: { children?: ReactNode }) {
  return <span className="m-soon">{children}</span>;
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warning" | "danger" | "success"; children: ReactNode }) {
  return <div className={`m-notice ${tone}`}>{children}</div>;
}

export type PillTone = "success" | "warning" | "info" | "neutral" | "danger" | "violet";
export function Pill({ tone = "neutral", children }: { tone?: PillTone; children: ReactNode }) {
  return <span className={`m-pill ${tone}`}>{children}</span>;
}
