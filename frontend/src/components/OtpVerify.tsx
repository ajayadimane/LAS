import { useState } from "react";
import type { ApiError } from "@/api/client";
import type { OtpChannel, OtpProof, OtpPurpose } from "@/api/otp";
import { useOtpFlow } from "@/lib/otpFlow";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { cn } from "@/lib/cn";

/**
 * Verify a mobile number or email with an OTP: send, type the code, verify.
 * The proof goes to the parent, which sends it with the save. Changing the
 * value (or the customer) after sending starts over: the session is bound to
 * exactly what was sent.
 */
export function OtpVerify({
  channel, value, personId, purpose, ready, verified, onVerified, onError, disabled,
}: {
  channel: OtpChannel;
  value: string;
  personId: string;
  purpose: OtpPurpose;
  /** The value is well-formed (and the customer known), so an OTP can be sent. */
  ready: boolean;
  /** The parent holds a proof for this exact value. */
  verified: boolean;
  onVerified: (proof: OtpProof) => void;
  /** Lets the parent react to a refusal, e.g. CUSTOMER_ALREADY_REGISTERED. */
  onError?: (error: ApiError) => void;
  disabled?: boolean;
}) {
  const otp = useOtpFlow({ channel, value, personId, purpose, onVerified, onError });
  const { session, code, setCode, wait, mmss, length, sender, sendLabel, exhausted } = otp;
  const label = channel === "mobile" ? "mobile number" : "email";
  // Tells the customer which SMS / email to look for.
  const from = sender ? (
    <>
      {" "}It comes {channel === "mobile" ? "by SMS from" : "by email from"}{" "}
      <span className="font-semibold text-accent-foreground">{sender}</span>
      {channel === "email" && " (check the spam folder too)"}.
    </>
  ) : null;

  if (verified) {
    return (
      <p className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-success px-2.5 py-1 text-xs font-semibold text-success-foreground">
        <Icon name="checkcircle" className="h-3.5 w-3.5" /> {channel === "mobile" ? "Mobile number" : "Email"} verified
      </p>
    );
  }

  const doSend = otp.send;
  const doVerify = () => otp.verify();

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {!(session && !exhausted) && (
          <Button size="sm" variant="outline" className="h-8 rounded-lg border-primary/30 bg-accent text-xs text-accent-foreground hover:bg-accent/70"
            onClick={doSend} disabled={disabled || !ready || otp.sending || wait > 0}>
            <Icon name="checkcircle" className="h-3.5 w-3.5" /> {sendLabel}
          </Button>
        )}
        {!session && !otp.sendError && (
          <p className="text-xs text-muted-foreground">Verify the {label} with a one-time code.{from}</p>
        )}
      </div>
      {session && !exhausted && (
        <div className="rounded-2xl border border-primary/15 bg-surface p-4">
          <p className="text-xs text-muted-foreground">
            Enter the {length}-digit OTP sent to <span className="font-semibold text-accent-foreground">{session.sent_to}</span>.{from}
          </p>
          <OtpBoxes length={length} value={code} label={`OTP sent to the ${label}`} disabled={disabled || otp.verifying}
            onChange={setCode} onEnter={() => code.length === length && doVerify()} />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <Button size="sm" className="rounded-lg" onClick={doVerify}
              disabled={disabled || code.length !== length || otp.verifying}>
              {otp.verifying ? "Verifying…" : "Verify OTP"}
            </Button>
            {wait > 0 ? (
              <span className="text-xs text-muted-foreground">Resend OTP in {mmss}</span>
            ) : (
              <button type="button" className="text-xs font-semibold text-primary hover:underline disabled:opacity-50"
                onClick={doSend} disabled={disabled || !ready || otp.sending}>
                {otp.sending ? "Sending…" : "Resend OTP"}
              </button>
            )}
          </div>
        </div>
      )}
      {otp.sendError && <p className="text-xs text-destructive">{otp.sendError.message}</p>}
      {otp.verifyError && (
        <p className="text-xs text-destructive">{otp.verifyError.message}</p>
      )}
    </div>
  );
}

/** One real input (paste, autofill, screen readers) drawn as a row of boxes. */
function OtpBoxes({ length, value, label, disabled, onChange, onEnter }: {
  length: number; value: string; label: string; disabled?: boolean;
  onChange: (v: string) => void; onEnter: () => void;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="relative mt-3 grid max-w-xs gap-2" style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}>
      {Array.from({ length }, (_, i) => (
        <span key={i} aria-hidden="true"
          className={cn("flex h-11 items-center justify-center rounded-lg border bg-card text-lg font-bold",
            focused && i === Math.min(value.length, length - 1) ? "border-primary ring-2 ring-primary/20" : "border-input")}>
          {value[i] ?? ""}
        </span>
      ))}
      <input
        inputMode="numeric" autoComplete="one-time-code" maxLength={length} aria-label={label}
        className="absolute inset-0 h-full w-full cursor-text opacity-0" disabled={disabled}
        value={value}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, length))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault(); // not the form's submit
            onEnter();
          }
        }}
      />
    </div>
  );
}
