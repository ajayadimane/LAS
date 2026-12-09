import { useEffect, useState } from "react";
import { ApiError } from "@/api/client";
import {
  normaliseOtpValue, useOtpSettings, useSendOtp, useVerifyOtp,
  type OtpChannel, type OtpProof, type OtpPurpose, type SendOtpResponse,
} from "@/api/otp";

/**
 * The OTP state machine shared by the web OtpVerify and the mobile OtpSheet:
 * send, type the code, verify. The session is bound to exactly what was
 * sent (person + normalised value): changing either starts over.
 */
export function useOtpFlow({ channel, value, personId, purpose, onVerified, onError }: {
  channel: OtpChannel;
  value: string;
  personId: string;
  purpose: OtpPurpose;
  onVerified: (proof: OtpProof) => void;
  /** Lets the caller react to a refusal, e.g. CUSTOMER_ALREADY_REGISTERED. */
  onError?: (error: ApiError) => void;
}) {
  const send = useSendOtp();
  const check = useVerifyOtp();
  const [session, setSession] = useState<(SendOtpResponse & { for: string }) | null>(null);
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const target = `${personId}|${normaliseOtpValue(channel, value)}`;
  const otpSettings = useOtpSettings().data;
  /** Who the SMS / email comes from, so the user knows what to look for. */
  const sender = (channel === "mobile" ? otpSettings?.sms_sender : otpSettings?.email_sender) ?? null;

  // A different value or customer: the old session proves nothing about it.
  useEffect(() => {
    if (session && session.for !== target) {
      setSession(null);
      setCode("");
      setWait(0); // the cooldown is per value
      check.reset();
    }
    send.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const doSend = () =>
    send.mutate(
      { channel, value: normaliseOtpValue(channel, value), purpose, person_id: personId },
      {
        onSuccess: (res) => {
          setSession({ ...res, for: target });
          setCode("");
          check.reset();
          setWait(res.resend_after_seconds);
        },
        onError: (err) => {
          if (err instanceof ApiError) {
            onError?.(err);
            // Too soon: show the countdown on the button instead.
            const secs = err.code === "OTP_RESEND_TOO_SOON" && /(\d+) seconds/.exec(err.message)?.[1];
            if (secs) setWait(Number(secs));
          }
        },
      },
    );

  /** The code can no longer be used: the user has to send a new one. */
  const exhausted = check.error instanceof ApiError
    && ["OTP_ATTEMPTS_EXCEEDED", "OTP_SESSION_EXPIRED", "OTP_ALREADY_USED"].includes(check.error.code ?? "");

  const doVerify = (otp = code) => {
    if (!session) return;
    check.mutate(
      { otp_session: session.otp_session, otp },
      { onSuccess: (res) => onVerified({ value: res.value, personId, token: res.verification_token }) },
    );
  };

  const length = session?.code_length ?? 6;
  const sendLabel = send.isPending ? "Sending…" : wait > 0 ? `Resend in ${wait}s` : session ? "Resend OTP" : "Send OTP";
  const mmss = `${String(Math.floor(wait / 60)).padStart(2, "0")}:${String(wait % 60).padStart(2, "0")}`;

  return {
    session, code, setCode, wait, mmss, length, sender, sendLabel, exhausted,
    send: doSend, verify: doVerify,
    sending: send.isPending, sendError: send.error,
    verifying: check.isPending, verifyError: check.error,
  };
}
