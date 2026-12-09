import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { useUpdateAddress, useUpdateEmail, type AddressInput, type BdCustomer } from '@/api/bd';
import { normaliseOtpValue, proves, useOtpSettings, type OtpProof } from '@/api/otp';
import { fullName, phone } from '@/lib/customer';
import InfoModal from '../../components/InfoModal';
import OtpSheet from '../../components/OtpSheet';
import { Notice } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import './EditCustomerModal.css';

/**
 * Edit a customer's email and address (web: pages/bd/EditDetails). Each is
 * its own vendor update, so only what changed is sent and each succeeds or
 * fails alone. A new email is verified by OTP first. Name and mobile have no
 * update API yet.
 */
type Form = { email_address: string } & AddressInput;
type Key = keyof Form;

const ADDRESS_KEYS = ['street_address', 'city', 'state_province', 'postal_code', 'country_code'] as const;

const fromCustomer = (c: BdCustomer): Form => ({
  email_address: c.email_address ?? '',
  street_address: c.address.street_address ?? '',
  city: c.address.city ?? '',
  state_province: c.address.state_province ?? '',
  postal_code: c.address.postal_code ?? '',
  country_code: c.address.country_code ?? 'IN',
});

/** Same rules as UpdateEmailRequest / UpdateAddressRequest in app/schemas/bd.py. */
function validate(f: Form): Partial<Record<Key, string>> {
  const e: Partial<Record<Key, string>> = {};
  const len = (v: string) => v.trim().length;
  if (!/^\S+@\S+\.\S+$/.test(f.email_address.trim())) e.email_address = 'Enter a valid email address';
  else if (len(f.email_address) > 100) e.email_address = 'Use at most 100 characters';
  if (len(f.street_address) < 1 || len(f.street_address) > 100) e.street_address = 'Street address is required';
  if (len(f.city) < 1 || len(f.city) > 100) e.city = 'City is required';
  if (len(f.state_province) < 2 || len(f.state_province) > 100) e.state_province = 'State is required';
  if (len(f.postal_code) < 5 || len(f.postal_code) > 12) e.postal_code = 'Enter a valid PIN code';
  if (!/^[A-Za-z]{2}$/.test(f.country_code.trim())) e.country_code = 'Use a 2-letter code, e.g. IN';
  return e;
}

const trim = (f: Form) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()])) as Form;

export default function EditCustomerModal({ open, onClose, bdId, customer }: {
  open: boolean; onClose: () => void; bdId: string; customer: BdCustomer;
}) {
  const personId = customer.person_id ?? '';
  const toast = useMToast();
  const email = useUpdateEmail(bdId, personId);
  const address = useUpdateAddress(bdId, personId);
  const otpRequired = useOtpSettings().data?.required ?? true;
  // What the vendor has; a saved part becomes the baseline so a retry resends only what failed.
  const [initial, setInitial] = useState(() => fromCustomer(customer));
  const [form, setForm] = useState(initial);
  const [submitted, setSubmitted] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const [proof, setProof] = useState<OtpProof>();
  const [otpOpen, setOtpOpen] = useState(false);
  const busy = email.isPending || address.isPending;

  // A fresh copy of the customer's details each time it opens.
  useEffect(() => {
    if (!open) return;
    const f = fromCustomer(customer);
    setInitial(f); setForm(f); setSubmitted(false); setFailed([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const t = trim(form);
  const fieldErrors = validate(form);
  const emailChanged = t.email_address.toLowerCase() !== initial.email_address.trim().toLowerCase();
  const emailVerified = proves(proof, 'email', form.email_address, personId);
  const errors = { ...fieldErrors };
  if (otpRequired && emailChanged && !errors.email_address && !emailVerified) errors.email_address = 'Verify the new email with an OTP';
  const addressChanged = ADDRESS_KEYS.some((k) => t[k] !== initial[k].trim());

  const set = (k: Key, transform: (v: string) => string = (v) => v) => (e: ChangeEvent<HTMLInputElement>) => {
    const value = transform(e.target.value);
    setForm((f) => ({ ...f, [k]: value }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length || busy) return;
    if (!emailChanged && !addressChanged) return onClose();
    const done: string[] = [];
    const errs: string[] = [];
    if (emailChanged) {
      try {
        await email.mutateAsync({ email_address: t.email_address, email_otp_token: emailVerified ? proof!.token : undefined });
        setInitial((i) => ({ ...i, email_address: t.email_address }));
        done.push('email');
      } catch (err) {
        errs.push(`Email: ${err instanceof Error ? err.message : 'not saved'}`);
      }
    }
    if (addressChanged) {
      try {
        const { email_address: _, ...addr } = t;
        await address.mutateAsync({ ...addr, country_code: addr.country_code.toUpperCase() });
        setInitial((i) => ({ ...i, ...addr }));
        done.push('address');
      } catch (err) {
        errs.push(`Address: ${err instanceof Error ? err.message : 'not saved'}`);
      }
    }
    setFailed(errs);
    if (done.length) toast.success(`${fullName(customer)}: ${done.join(' and ')} updated`);
    if (!errs.length) onClose();
  };

  const input = (k: Key, label: string, props: {
    type?: string; inputMode?: 'numeric' | 'email'; autoComplete?: string; maxLength?: number; transform?: (v: string) => string;
  } = {}) => {
    const err = submitted ? errors[k] : undefined;
    return (
      <div className="ec-field">
        <label htmlFor={`ec-${k}`}>{label} <span>*</span></label>
        <input id={`ec-${k}`} className={err ? 'error' : ''} value={form[k]} onChange={set(k, props.transform)}
          type={props.type ?? 'text'} inputMode={props.inputMode} autoComplete={props.autoComplete} maxLength={props.maxLength} disabled={busy} />
        {k === 'email_address' && otpRequired && emailChanged && !fieldErrors.email_address && (
          <div className="ec-verify">
            {emailVerified
              ? <span className="ok">✓ New email verified</span>
              : <button type="button" onClick={() => setOtpOpen(true)}>Verify with OTP</button>}
          </div>
        )}
        {err && <p className="ec-error">{err}</p>}
      </div>
    );
  };

  return (
    <InfoModal open={open} title="Edit customer details" onClose={busy ? () => {} : onClose}>
      <form onSubmit={submit} noValidate>
        <div className="ec-locked">
          <div className="ec-locked-grid">
            <div><span>Full name</span><strong>{fullName(customer)}</strong></div>
            <div><span>Mobile number</span><strong>{phone(customer)}</strong></div>
          </div>
          <p>Name and mobile number can&apos;t be changed here yet.</p>
        </div>

        <div className="ec-fields">
          {input('email_address', 'Email ID', { type: 'email', inputMode: 'email', autoComplete: 'off' })}
          {input('street_address', 'Street address', { autoComplete: 'street-address' })}
          <div className="ec-row">
            {input('city', 'City', { autoComplete: 'address-level2' })}
            {input('state_province', 'State', { autoComplete: 'address-level1' })}
          </div>
          <div className="ec-row">
            {input('postal_code', 'PIN code', { inputMode: 'numeric', autoComplete: 'postal-code', transform: (v) => v.replace(/\D/g, '').slice(0, 6) })}
            {input('country_code', 'Country code', { maxLength: 2, transform: (v) => v.replace(/[^a-z]/gi, '').toUpperCase().slice(0, 2) })}
          </div>
        </div>

        {failed.length > 0 && (
          <div className="ec-failed"><Notice tone="danger">{failed.map((m) => <span key={m} style={{ display: 'block' }}>{m}</span>)}</Notice></div>
        )}

        <div className="ec-actions">
          <button type="button" className="ec-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="ec-save" disabled={busy || (!emailChanged && !addressChanged)}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>

      {otpRequired && emailChanged && !fieldErrors.email_address && (
        <OtpSheet open={otpOpen} onClose={() => setOtpOpen(false)} channel="email"
          value={normaliseOtpValue('email', form.email_address)} personId={personId} purpose="update"
          onVerified={(p) => { setProof(p); setOtpOpen(false); }} />
      )}
    </InfoModal>
  );
}
