import { useState, type ChangeEvent, type FormEvent, type ReactNode, type ComponentType, type SVGProps } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCreateCustomer, useCreateLogin, useOpenWallet, type CreateCustomerInput } from '@/api/bd';
import { ApiError } from '@/api/client';
import { normaliseOtpValue, proves, useOtpSettings, type OtpChannel, type OtpProof } from '@/api/otp';
import { mainServices, useCustomerServices } from '@/api/services';
import { useSession } from '@/auth/AuthContext';
import { paths } from '@/routes';
import {
  ArrowRightIcon, CheckCircleIcon, ChevronLeftIcon, GlobeIcon, HashIcon, MailCheckIcon, MailIcon, MapPinIcon, PlusIcon,
} from '../../components/Icons';
import OtpSheet from '../../components/OtpSheet';
import { BdReportCard } from '../../components/ReportView';
import { ErrorState, Loading, Notice } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import AddServicesSheet from './AddServicesSheet';
import PaymentOverview from './PaymentOverview';
import ServiceList from './ServiceList';
import ServicesStep from './ServicesStep';
import DocumentList from './DocumentList';
import nameIcon from '../../images/Name_Icon.png';
import mobileIcon from '../../images/Mobile_Icon.png';
import messageIcon from '../../images/Message_Icon.png';
import encryptedIcon from '../../images/Encrypted_Icon.png';
import './AddCustomer.css';
import './CustomerView.css';

/**
 * Add customer (web: pages/bd/AddCustomer). One middleware call registers the
 * person, opens the wallet and creates the login; services unlock once the
 * wallet is open. The step is page state, not in the URL, like the web. The
 * login's password is emailed to the customer only: the BA never sees it.
 * Mobile and email are each verified by OTP before saving (unless OTP is off).
 */
type Form = Required<Omit<CreateCustomerInput, 'country_code' | 'mobile_otp_token' | 'email_otp_token'>>;
type Key = keyof Form;

const EMPTY: Form = {
  first_name: '', last_name: '', mobile_number: '', email_address: '',
  street_address: '', city: '', state_province: '', postal_code: '',
};
const STEPS = ['Customer details', 'Services & docs', 'Uploads', 'Analysis'];
const digits = (s: string) => s.replace(/\D/g, '');
const formatMobile = (v: string) => (v.length > 5 ? `${v.slice(0, 5)} ${v.slice(5)}` : v);

/** Same rules as CreateCustomerRequest in app/schemas/bd.py. */
function validate(f: Form): Partial<Record<Key, string>> {
  const e: Partial<Record<Key, string>> = {};
  const len = (v: string) => v.trim().length;
  if (len(f.first_name) < 1) e.first_name = 'First name is required';
  else if (len(f.first_name) > 50) e.first_name = 'Use at most 50 characters';
  if (len(f.last_name) > 50) e.last_name = 'Use at most 50 characters';
  if (digits(f.mobile_number).length !== 10) e.mobile_number = 'Enter a valid 10-digit mobile number';
  if (!/^\S+@\S+\.\S+$/.test(f.email_address.trim())) e.email_address = 'Enter a valid email address';
  else if (len(f.email_address) > 100) e.email_address = 'Use at most 100 characters';
  if (len(f.street_address) < 1 || len(f.street_address) > 100) e.street_address = 'Street address is required';
  if (len(f.city) < 1 || len(f.city) > 100) e.city = 'City is required';
  if (len(f.state_province) < 2 || len(f.state_province) > 100) e.state_province = 'State is required';
  if (len(f.postal_code) < 5 || len(f.postal_code) > 12) e.postal_code = 'Enter a valid postal code';
  return e;
}

function Field({ label, required, icon: Icon, img, error, children }: {
  label: string; required?: boolean; icon?: ComponentType<SVGProps<SVGSVGElement>>; img?: string; error?: string | false; children: ReactNode;
}) {
  return (
    <div className="ac-field">
      <label className="ac-label">{label}{required && <span className="ac-req">*</span>}</label>
      <div className={`ac-input ${error ? 'error' : ''}`}>
        {img ? <img src={img} alt="" className="ac-input-img" /> : Icon && <Icon className="ac-input-icon" />}
        {children}
      </div>
      {error && <p className="ac-error">{error}</p>}
    </div>
  );
}

/** Steps past `reachable` cannot be opened yet: services need the wallet, uploads a paid service, analysis a document. */
function Stepper({ current, reachable, onSelect }: { current: number; reachable: number; onSelect: (n: number) => void }) {
  return (
    <div className="ac-card ac-stepper" style={{ gridTemplateColumns: `repeat(${STEPS.length}, 1fr)` }}>
      {STEPS.map((label, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'active' : 'pending';
        return (
          <button type="button" key={label} className={`ac-step ${state}`} disabled={n > reachable} onClick={() => onSelect(n)}
            aria-current={state === 'active' ? 'step' : undefined} style={{ background: 'none', border: 0 }}>
            <span className="ac-step-dot">
              {state === 'done' ? (
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              ) : n}
            </span>
            <span className="ac-step-label">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The login was created; the password went to the customer by email only (user, 2026-12-02). */
function Credentials({ userId, emailedTo, emailError }: { userId: string; emailedTo: string | null; emailError: string | null }) {
  return (
    <div role="status" className="ac-creds">
      <strong>Customer login created</strong>
      <dl>
        <dt>User ID</dt><dd>{userId}</dd>
        <dt>Password</dt><dd aria-label="Password hidden">••••••••••••</dd>
      </dl>
      {emailedTo
        ? <p className="ok">✓ The password was emailed to the customer at {emailedTo}.</p>
        : <p className="warn">{emailError ?? 'The login details were not emailed.'} The customer has not received their password.</p>}
    </div>
  );
}

export default function AddCustomer() {
  const navigate = useNavigate();
  const toast = useMToast();
  const session = useSession()!; // RequireRole guarantees a BD session
  const bdId = session.userId;
  const create = useCreateCustomer(bdId);
  const openWallet = useOpenWallet(bdId);
  const createLogin = useCreateLogin(bdId);
  const otpRequired = useOtpSettings().data?.required ?? true;

  const [form, setForm] = useState<Form>(EMPTY);
  const [submitted, setSubmitted] = useState(false);
  const [proofs, setProofs] = useState<{ mobile?: OtpProof; email?: OtpProof }>({});
  const [otpFor, setOtpFor] = useState<OtpChannel | null>(null);
  const [registeredMobile, setRegisteredMobile] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  const [adding, setAdding] = useState(false);
  const go = (n: number) => { setStep(n); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  const fieldErrors = validate(form);
  const mobile = digits(form.mobile_number);
  // Both proofs are for this registration, i.e. this mobile: change it and both start over.
  const mobileVerified = proves(proofs.mobile, 'mobile', form.mobile_number, mobile);
  const emailVerified = proves(proofs.email, 'email', form.email_address, mobile);
  const errors = { ...fieldErrors };
  if (otpRequired && !errors.mobile_number && !mobileVerified) errors.mobile_number = 'Please verify the mobile number';
  if (otpRequired && !errors.email_address && !emailVerified) errors.email_address = 'Please verify the email';
  const show = (k: Key) => submitted && errors[k];
  const set = (k: Key, transform: (v: string) => string = (v) => v) => (e: ChangeEvent<HTMLInputElement>) => {
    const value = transform(e.target.value);
    setForm((f) => ({ ...f, [k]: value }));
  };

  // Registered: by this form, or (after a 409) an existing customer whose wallet we finished.
  const personId = create.data?.person_id ?? openWallet.data?.person_id ?? null;
  const walletReady = !!create.data?.wallet_opened || openWallet.isSuccess;
  const locked = personId !== null || create.isPending;
  const alreadyRegistered =
    (create.error instanceof ApiError && create.error.status === 409) || (registeredMobile !== null && registeredMobile === mobile);
  const name = [form.first_name.trim(), form.last_name.trim()].filter(Boolean).join(' ');

  const loginReady = !!create.data?.login_created || (createLogin.isSuccess && !createLogin.data.already_exists);
  const loginExisted = !!createLogin.data?.already_exists || create.data?.login_error?.status === 409;
  const newLogin = createLogin.data && !createLogin.data.already_exists ? createLogin.data
    : create.data?.login_created ? create.data : null;
  const emailed = newLogin?.credentials_emailed ? form.email_address.trim() : null;
  const loginUserId = createLogin.data?.login_user_id ?? create.data?.login_user_id ?? personId;
  const loginFailed = personId !== null && !loginReady && !loginExisted && (!!create.data?.login_error || createLogin.isError);

  const sendOtp = (channel: OtpChannel) => {
    const key: Key = channel === 'mobile' ? 'mobile_number' : 'email_address';
    if (fieldErrors[key] || (channel === 'email' && fieldErrors.mobile_number)) { setSubmitted(true); return; }
    setOtpFor(channel);
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    if (Object.keys(errors).length) {
      document.querySelector('.ac-input.error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (locked) return;
    create.mutate(
      {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim() || undefined,
        mobile_number: mobile,
        email_address: form.email_address.trim(),
        street_address: form.street_address.trim(),
        city: form.city.trim(),
        state_province: form.state_province.trim(),
        postal_code: form.postal_code.trim(),
        mobile_otp_token: mobileVerified ? proofs.mobile!.token : undefined,
        email_otp_token: emailVerified ? proofs.email!.token : undefined,
      },
      {
        onSuccess: (res) => {
          if (res.wallet_opened && res.login_created) toast.success(`${name} saved`, 'Service fee account opened and login created.');
          else toast.warning(`${name} saved`, 'Setup is not complete yet.');
        },
      },
    );
  };

  const retryWallet = (id: string) => openWallet.mutate(id, { onSuccess: () => toast.success('Service fee account opened') });
  const retryLogin = (id: string) =>
    createLogin.mutate(id, { onSuccess: (res) => toast.success(res.already_exists ? 'This customer already has a login' : 'Login created') });
  const finishSetup = (id: string) => openWallet.mutate(id, { onSuccess: () => retryLogin(id) });

  const services = useCustomerServices(bdId, walletReady ? personId : null);
  const data = services.data;
  const all = data?.services ?? [];
  const paid = mainServices(all).filter((s) => s.opted);
  const withDocs = paid.filter((s) => s.document);
  const reachable = !walletReady ? 1 : paid.length === 0 ? 2 : withDocs.length === 0 ? 3 : 4;
  const goBack = () => (step > 1 ? go(step - 1) : navigate(paths.bdCustomers));

  const otpButton = (channel: OtpChannel, verified: boolean) => {
    if (!otpRequired || locked) return null;
    if (verified) {
      return <span className="ac-verified-badge"><CheckCircleIcon width="14" height="14" /> {channel === 'mobile' ? 'Mobile' : 'Email'} verified</span>;
    }
    const needsMobile = channel === 'email' && !!fieldErrors.mobile_number;
    return (
      <div className="ac-inline-row">
        <button type="button" className="ac-otp-btn" onClick={() => sendOtp(channel)}
          disabled={(channel === 'mobile' ? !!fieldErrors.mobile_number : !!fieldErrors.email_address) || needsMobile}>
          {channel === 'mobile' ? <img src={messageIcon} alt="" className="ac-otp-img" /> : <MailCheckIcon />} Send OTP
        </button>
        <p className="ac-hint">{needsMobile ? 'Enter the mobile number first.' : `Verify the ${channel === 'mobile' ? 'mobile number' : 'email'} with a one-time code.`}</p>
      </div>
    );
  };

  const stepBody = () => {
    if (!personId || !walletReady) return null;
    if (services.isPending) return <Loading label="Loading services…" />;
    if (services.isError) return <ErrorState error={services.error} onRetry={() => services.refetch()} />;
    if (!data) return null;
    if (step === 2) {
      if (paid.length === 0 && !all.some((s) => s.requested)) {
        return <ServicesStep bdId={bdId} personId={personId} opted={[]} firstPayment={data.first_payment}
          blocked={data.payment_in_progress} onPaid={() => go(3)} onBack={() => go(1)} backLabel="Back" />;
      }
      return (
        <>
          <section className="ac-card">
            <div className="ac-svc-head">
              <h2>Services</h2>
              <button type="button" className="cv-edit cv-add-head" disabled={data.payment_in_progress} onClick={() => setAdding(true)}>
                <PlusIcon width="16" height="16" /> Add services
              </button>
            </div>
            <div className="cp-body" style={{ paddingBottom: 16 }}><ServiceList bdId={bdId} personId={personId} data={data} onUpload={() => go(3)} onReport={() => go(4)} /></div>
          </section>
          <div className="cv-overview"><PaymentOverview data={data} titleId="ac-po-title" collapsible /></div>
          <AddServicesSheet open={adding} onClose={() => setAdding(false)} bdId={bdId} personId={personId}
            opted={all.filter((s) => s.opted || s.requested).map((s) => s.code)} firstPayment={data.first_payment}
            blocked={data.payment_in_progress} onPaid={() => setAdding(false)} />
        </>
      );
    }
    if (step === 3) return <div className="cp-body" style={{ padding: 0 }}><DocumentList bdId={bdId} personId={personId} onAddServices={() => go(2)} /></div>;
    return (
      <section className="ac-card">
        {withDocs.length === 0
          ? <p className="cv-pad cv-empty">Upload a document to start its analysis.</p>
          : <div className="cv-analysis">{withDocs.map((s) => <BdReportCard key={s.code} bdId={bdId} personId={personId} service={s} />)}</div>}
      </section>
    );
  };

  return (
    <div className={`ac-page ${step === 2 && paid.length === 0 ? 'has-footer' : ''}`}>
      <header className="ac-header">
        <button type="button" className="ac-back" aria-label="Back" onClick={goBack}><ChevronLeftIcon /></button>
        <div className="ac-header-text">
          <h1>Add New Customer</h1>
          <p>Complete the customer onboarding process</p>
        </div>
        <span className="ac-step-pill"><i className="ac-pill-dot" />Step {step} of {STEPS.length}</span>
      </header>

      <main className="ac-body">
        <Stepper current={step} reachable={reachable} onSelect={go} />

        {step === 1 ? (
          <form className="ac-card ac-form" onSubmit={onSave} noValidate>
            <div className="ac-section-head">
              <span className="ac-section-num">1</span>
              <div>
                <h2>Customer details</h2>
                <p>Provide the primary borrower&apos;s personal identification and residential address.</p>
              </div>
            </div>

            <fieldset className="ac-fields" disabled={locked} style={{ border: 0, minWidth: 0 }}>
              <Field label="First name" required img={nameIcon} error={show('first_name')}>
                <input placeholder="Enter first name" autoComplete="off" value={form.first_name} onChange={set('first_name')} />
              </Field>
              <Field label="Last name" img={nameIcon} error={show('last_name')}>
                <input placeholder="Enter last name" autoComplete="off" value={form.last_name} onChange={set('last_name')} />
              </Field>
              <div>
                <Field label="Mobile number" required img={mobileIcon} error={show('mobile_number')}>
                  <span className="ac-prefix">+91</span>
                  <input inputMode="numeric" autoComplete="off" placeholder="98765 43210" value={formatMobile(mobile)}
                    onChange={set('mobile_number', (v) => digits(v).slice(0, 10))} />
                  {mobileVerified && <CheckCircleIcon className="ac-verified-icon" />}
                </Field>
                <p className="ac-hint">Also becomes the customer&apos;s ID.</p>
                {otpButton('mobile', mobileVerified)}
              </div>
              <div>
                <Field label="Email ID" required icon={MailIcon} error={show('email_address')}>
                  <input type="email" autoComplete="off" placeholder="name@example.com" value={form.email_address} onChange={set('email_address')} />
                  {emailVerified && <CheckCircleIcon className="ac-verified-icon" />}
                </Field>
                {otpButton('email', emailVerified)}
              </div>
              <Field label="Street address" required icon={MapPinIcon} error={show('street_address')}>
                <input placeholder="House no., street, area" autoComplete="street-address" value={form.street_address} onChange={set('street_address')} />
              </Field>
              <Field label="City" required icon={MapPinIcon} error={show('city')}>
                <input placeholder="Bengaluru" autoComplete="address-level2" value={form.city} onChange={set('city')} />
              </Field>
              <Field label="State" required icon={MapPinIcon} error={show('state_province')}>
                <input placeholder="Karnataka" autoComplete="address-level1" value={form.state_province} onChange={set('state_province')} />
              </Field>
              <Field label="Postal code" required icon={HashIcon} error={show('postal_code')}>
                <input inputMode="numeric" autoComplete="postal-code" placeholder="560001" value={form.postal_code}
                  onChange={set('postal_code', (v) => digits(v).slice(0, 6))} />
              </Field>
              {/* The middleware registers every customer in India (country code from config). */}
              <Field label="Country" icon={GlobeIcon}>
                <input value="India (IN)" disabled />
              </Field>
            </fieldset>

            <div className="ac-results">
              {(create.isError || alreadyRegistered) && (
                <Notice tone="danger">
                  {create.error?.message ?? 'A customer with this mobile number is already registered.'}
                  {alreadyRegistered && !openWallet.isSuccess && (
                    <>
                      <span style={{ display: 'block', marginTop: 6, fontSize: 12.5 }}>
                        If you added this customer before and their service fee account or login was not set up, you can finish that now.
                      </span>
                      <button type="button" className="m-btn outline" disabled={openWallet.isPending} onClick={() => finishSetup(mobile)}>
                        {openWallet.isPending ? 'Opening service fee account…' : 'Finish setup for this customer'}
                      </button>
                      {openWallet.isError && <span style={{ display: 'block', marginTop: 6 }}>{openWallet.error.message}</span>}
                    </>
                  )}
                </Notice>
              )}
              {personId && walletReady && (
                <Notice tone="success">
                  {create.data ? `${name} is registered and their service fee account is open.` : 'Service fee account opened for the existing customer.'}{' '}
                  Continue to choose services.
                </Notice>
              )}
              {create.data && !walletReady && (
                <Notice tone="warning">
                  {name} is registered, but their service fee account could not be opened: {create.data.wallet_error?.message}
                  <button type="button" className="m-btn primary" disabled={openWallet.isPending} onClick={() => retryWallet(create.data.person_id)}>
                    {openWallet.isPending ? 'Opening service fee account…' : 'Retry opening service fee account'}
                  </button>
                  {openWallet.isError && <span style={{ display: 'block', marginTop: 6 }}>{openWallet.error.message}</span>}
                </Notice>
              )}
              {newLogin && loginUserId && (
                <Credentials userId={loginUserId} emailedTo={emailed} emailError={newLogin.credentials_email_error ?? null} />
              )}
              {personId && loginExisted && !newLogin && (
                <Notice tone="success">This customer already has a login. Their password is unchanged.</Notice>
              )}
              {loginFailed && (
                <Notice tone="warning">
                  {name || 'The customer'} is registered, but their login could not be created:{' '}
                  {createLogin.error?.message ?? create.data?.login_error?.message}
                  <button type="button" className="m-btn primary" disabled={createLogin.isPending} onClick={() => retryLogin(personId)}>
                    {createLogin.isPending ? 'Creating login…' : 'Retry creating login'}
                  </button>
                </Notice>
              )}
            </div>

            <div className="ac-actions">
              {personId === null ? (
                <>
                  <button type="button" className="ac-btn-outline" onClick={() => navigate(paths.bdCustomers)}>Cancel</button>
                  <button type="submit" className="ac-btn-primary" disabled={create.isPending}>
                    {create.isPending ? 'Saving customer…' : <>Save customer <ArrowRightIcon width="16" height="16" /></>}
                  </button>
                </>
              ) : (
                <button type="button" className="ac-btn-primary" disabled={!walletReady} onClick={() => go(2)}>
                  Continue to services <ArrowRightIcon width="16" height="16" />
                </button>
              )}
            </div>
            {submitted && Object.keys(errors).length > 0 && !locked && (
              <p className="ac-form-error">Fix the highlighted fields to continue.</p>
            )}
          </form>
        ) : stepBody()}

        {personId && step > 1 && (
          <div className="ac-wizard-nav">
            {step < STEPS.length && (
              <button type="button" className="m-btn outline" disabled={reachable <= step} onClick={() => go(step + 1)}>
                Next: {STEPS[step]} <ArrowRightIcon width="16" height="16" />
              </button>
            )}
            <button type="button" className="m-btn primary" onClick={() => navigate(paths.bdCustomer(personId))}>
              View customer <ArrowRightIcon width="16" height="16" />
            </button>
          </div>
        )}

        {step === 1 && (
          <p className="ac-secure">
            <img src={encryptedIcon} alt="" className="ac-secure-img" />
            <span>256-bit encrypted bank-grade data transmission &amp; LAS regulatory compliant</span>
          </p>
        )}
      </main>

      {/* Mounted while the form is open: each code is bound to exactly this value and mobile. */}
      {otpRequired && !locked && !fieldErrors.mobile_number && (
        <OtpSheet open={otpFor === 'mobile'} onClose={() => setOtpFor(null)} channel="mobile"
          value={normaliseOtpValue('mobile', form.mobile_number)} personId={mobile} purpose="register"
          onVerified={(p) => { setProofs((x) => ({ ...x, mobile: p })); setOtpFor(null); }}
          onError={(err) => {
            if (err.code === 'CUSTOMER_ALREADY_REGISTERED') { setRegisteredMobile(mobile); setOtpFor(null); }
          }} />
      )}
      {otpRequired && !locked && !fieldErrors.mobile_number && !fieldErrors.email_address && (
        <OtpSheet open={otpFor === 'email'} onClose={() => setOtpFor(null)} channel="email"
          value={normaliseOtpValue('email', form.email_address)} personId={mobile} purpose="register"
          onVerified={(p) => { setProofs((x) => ({ ...x, email: p })); setOtpFor(null); }} />
      )}
    </div>
  );
}
