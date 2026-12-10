import { useState } from "react";
import { ApiError } from "@/api/client";

/**
 * A DPR that does not name the customer (user, 2026-12-10). The upload answers
 * 409 DPR_NAME_MISMATCH with `error.details.override`:
 * - CONFIRM: the service is paid (Pay now, or Pay later settled) -- ask "go
 *   ahead anyway?"; yes re-sends the same file with acceptNameMismatch.
 * - PAY_NOW_REQUIRED: Pay later still owed -- "only with Pay now; pay now?";
 *   yes shows the QR for `amount_due`. Once the BA confirms receipt
 *   (dues/confirm on `due_service`) the same file can be sent with the flag.
 * Shared by the web and mobile layouts; each draws its own dialog.
 */

export const DPR_NAME_MISMATCH = "DPR_NAME_MISMATCH";

export interface NameMismatch {
  kind: "confirm" | "payNow";
  message: string;
  /** What is still owed for this service (Pay later), when known. */
  amountDue: number | null;
  /** The service's key in /dues (`code` or `code#round`). */
  dueService: string | null;
}

interface MismatchDetails {
  override?: unknown;
  amount_due?: unknown;
  due_service?: unknown;
}

/** The name-mismatch prompt this upload error asks for; null for any other error. */
export function readNameMismatch(error: unknown): NameMismatch | null {
  if (!(error instanceof ApiError) || error.code !== DPR_NAME_MISMATCH) return null;
  const details = ((error.body as { error?: { details?: MismatchDetails } } | null)?.error?.details) ?? {};
  const kind = details.override === "CONFIRM" ? "confirm" : details.override === "PAY_NOW_REQUIRED" ? "payNow" : null;
  if (!kind) return null; // an older server: the plain refusal, shown inline as before
  return {
    kind,
    message: error.message,
    amountDue: typeof details.amount_due === "number" ? details.amount_due : null,
    dueService: typeof details.due_service === "string" ? details.due_service : null,
  };
}

/** The upload error to show inline: none while the mismatch prompt is asking. */
export function uploadErrorText(upload: { isError: boolean; error: Error | null }): string | null {
  if (!upload.isError || !upload.error) return null;
  return readNameMismatch(upload.error) ? null : upload.error.message;
}

export interface PendingMismatch extends NameMismatch {
  file: File;
  /** The Pay later customer said yes: show the QR / "customer has paid". */
  paying: boolean;
}

/**
 * The prompt's state for one upload control. In the mutation's onError call
 * `flow.catch(file, error)`; render the dialog while `flow.pending` is set.
 */
export function useNameMismatchFlow() {
  const [pending, setPending] = useState<PendingMismatch | null>(null);
  return {
    pending,
    /** True when `error` is a name mismatch to ask about (the prompt opens). */
    catch(file: File, error: unknown): boolean {
      const mismatch = readNameMismatch(error);
      setPending(mismatch ? { ...mismatch, file, paying: false } : null);
      return mismatch !== null;
    },
    pay: () => setPending((p) => (p ? { ...p, paying: true } : p)),
    close: () => setPending(null),
  };
}

export type NameMismatchFlow = ReturnType<typeof useNameMismatchFlow>;

/** Titles and button labels, the same in both layouts. */
export const MISMATCH_COPY = {
  confirm: { title: "This DPR is not in the customer's name", yes: "Yes, analyse it", no: "No, upload another" },
  payNow: { title: "Available only with Pay now", yes: "Yes, pay now", no: "No, upload another" },
  paying: { title: "Pay now to analyse this DPR" },
  customerWaits:
    "Your Business Associate confirms your payment. After that, upload this DPR again and choose \"Yes, analyse it\".",
  bdConfirm:
    "Confirm once the customer has paid. The DPR is then uploaded and its analysis starts.",
} as const;

/** The report's note when its DPR did not name the customer (report summary `name_override`). */
export function nameOverrideNote(override: { by_role: "customer" | "bd"; at: string | null } | null | undefined): string | null {
  if (!override) return null;
  const who = override.by_role === "bd" ? "the Business Associate" : "the customer";
  const when = override.at ? ` on ${new Date(override.at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : "";
  return `This DPR does not mention the registered customer's name. It was analysed at the request of ${who}${when}.`;
}
