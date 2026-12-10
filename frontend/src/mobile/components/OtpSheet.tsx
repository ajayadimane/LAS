import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';
import type { ApiError } from '@/api/client';
import type { OtpChannel, OtpProof, OtpPurpose } from '@/api/otp';
import { useOtpFlow } from '@/lib/otpFlow';
import { ShieldCheckIcon, CloseIcon } from './Icons';
import { useSheet } from '../ui/useSheet';
import './OtpSheet.css';

/**
 * Bottom-sheet OTP verification, on the real OTP service (same state machine
 * as the web OtpVerify, lib/otpFlow). Opening it sends the code; the proof
 * goes to the parent, which sends it with the save. Keep it mounted while the
 * form is open: the sent code is bound to exactly this value and person.
 */
export default function OtpSheet({
  open, onClose, channel, value, personId, purpose, onVerified, onError,
}: {
  open: boolean;
  onClose: () => void;
  channel: OtpChannel;
  value: string;
  personId: string;
  purpose: OtpPurpose;
  onVerified: (proof: OtpProof) => void;
  onError?: (error: ApiError) => void;
}) {
  const otp = useOtpFlow({ channel, value, personId, purpose, onVerified, onError });
  const refs = useRef<Array<HTMLInputElement | null>>([]);
  const autoSent = useRef<string | null>(null);
  const target = `${personId}|${value}`;
  useSheet(open, onClose);

  // Opening the sheet sends the code once per value (a ref, so StrictMode's
  // double effect never sends two).
  useEffect(() => {
    if (!open || otp.session || otp.sending || autoSent.current === target) return;
    autoSent.current = target;
    otp.send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target]);

  useEffect(() => {
    if (!open || !otp.session) return undefined;
    const t = setTimeout(() => refs.current[0]?.focus(), 250);
    return () => clearTimeout(t);
  }, [open, otp.session]);

  if (!open) return null;

  const length = otp.length;
  const digits = Array.from({ length }, (_, i) => otp.code[i] ?? '');
  const label = channel === 'mobile' ? 'Mobile Number' : 'Email ID';
  const error = otp.verifyError?.message ?? otp.sendError?.message ?? null;

  const handleChange = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, '');
    const next = [...digits];
    if (!clean) {
      next[index] = '';
    } else {
      clean.split('').slice(0, length - index).forEach((c, k) => { next[index + k] = c; });
      refs.current[Math.min(index + clean.length, length - 1)]?.focus();
    }
    otp.setCode(next.join('').slice(0, length));
  };

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) refs.current[index - 1]?.focus();
    if (e.key === 'ArrowLeft' && index > 0) refs.current[index - 1]?.focus();
    if (e.key === 'ArrowRight' && index < length - 1) refs.current[index + 1]?.focus();
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (otp.code.length !== length || otp.verifying || otp.exhausted) return;
    otp.verify();
  };

  const canEnter = !!otp.session && !otp.exhausted;

  return (
    <div className="otp-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="otp-sheet" role="dialog" aria-modal="true" aria-labelledby="otp-title" onSubmit={handleSubmit}>
        <div className="otp-sheet-top">
          <span className="otp-handle" />
          <button type="button" className="otp-close" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
          <span className="otp-badge"><ShieldCheckIcon /></span>
        </div>

        <div className="otp-sheet-body">
          <h2 id="otp-title" className="otp-title">
            <ShieldCheckIcon width="15" height="15" className="otp-title-icon" />
            Verify {label}
          </h2>

          {!otp.session ? (
            <p className="otp-sending">{otp.sending ? 'Sending the code…' : otp.sendError ? '' : 'Preparing…'}</p>
          ) : (
            <>
              <p className="otp-desc">
                Enter the {length}-digit verification code sent to <strong>{otp.session.sent_to}</strong>.
              </p>
              {otp.sender && (
                <p className="otp-from">
                  It comes {channel === 'mobile' ? 'by SMS from' : 'by email from'} <b>{otp.sender}</b>
                  {channel === 'email' && ' (check the spam folder too)'}.
                </p>
              )}
              <div className="otp-boxes" style={{ gridTemplateColumns: `repeat(${length}, 1fr)` }}>
                {digits.map((d, i) => (
                  <input
                    key={i}
                    ref={(el) => { refs.current[i] = el; }}
                    className={`otp-digit ${d ? 'filled' : ''} ${otp.verifyError ? 'error' : ''}`}
                    inputMode="numeric"
                    autoComplete={i === 0 ? 'one-time-code' : 'off'}
                    maxLength={length}
                    value={d}
                    disabled={!canEnter || otp.verifying}
                    aria-label={`Digit ${i + 1}`}
                    onChange={(e) => handleChange(i, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(i, e)}
                    onFocus={(e) => e.target.select()}
                  />
                ))}
              </div>
            </>
          )}

          {error && <p className="otp-error">{error}</p>}

          <p className="otp-resend">
            {otp.exhausted ? 'This code can no longer be used. ' : otp.session ? "Didn't receive the code? " : ''}
            {otp.wait > 0 ? (
              <span className="otp-resend-timer">Resend in {otp.mmss}</span>
            ) : (
              <button type="button" className="otp-resend-btn" disabled={otp.sending} onClick={() => otp.send()}>
                {otp.sending ? 'Sending…' : otp.session ? 'Resend' : 'Send code'}
              </button>
            )}
          </p>

          <button type="submit" className="otp-submit" disabled={!canEnter || otp.code.length !== length || otp.verifying}>
            {otp.verifying ? 'Verifying…' : 'Verify OTP'}
          </button>
        </div>
      </form>
    </div>
  );
}
