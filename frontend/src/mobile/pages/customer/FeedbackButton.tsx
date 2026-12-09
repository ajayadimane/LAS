import { useCallback, useRef, useState, type ReactElement, type SVGProps } from 'react';
import {
  useFeedbackOptions, useMyFeedback, useMyProfile, useSubmitFeedback,
  type FeedbackCategory, type FeedbackItem, type FeedbackKind, type FeedbackOptions, type FeedbackReceipt,
} from '@/api/customer';
import { useCatalog, type CustomerService } from '@/api/services';
import { phone } from '@/lib/customer';
import {
  PRIORITY_LABEL, PRIORITY_TONE, RATING_LABELS, STATUS_LABEL, STATUS_TONE,
  attachmentProblem, attachmentType, fileSize, hoursText, raise, readBase64,
} from '@/lib/feedback';
import { ErrorState, Loading, Notice, errorText } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import { useSheet } from '../../ui/useSheet';
import './FeedbackButton.css';

/* ---------- icons ---------- */
type P = SVGProps<SVGSVGElement>;
const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.8, 'aria-hidden': true } as const;
const Ic = {
  chat: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} {...p}><path d="M4 5h16v11H9l-5 4z" /></svg>,
  pencil: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M4 20h4L19 9l-4-4L4 16z" /></svg>,
  history: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3 4v4h4M12 8v4.5l3 2" /></svg>,
  close: (p: P) => <svg viewBox="0 0 24 24" width="20" height="20" {...svg} strokeWidth="2" {...p}><path d="M6 6l12 12M18 6L6 18" /></svg>,
  smile: (p: P) => <svg viewBox="0 0 24 24" width="22" height="22" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8M9 10h.01M15 10h.01" strokeWidth="2.2" /></svg>,
  flag: (p: P) => <svg viewBox="0 0 24 24" width="22" height="22" {...svg} {...p}><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></svg>,
  tick: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M8 12.3l2.7 2.7L16 9.7" /></svg>,
  spark: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /></svg>,
  wallet: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M16 12.5h2M3 9.5h13" /></svg>,
  report: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 17v-2M12 17v-4M15 17v-6" /></svg>,
  grid: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="4" y="4" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" /></svg>,
  people: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.6.9 2.7 2.6 3 5.2" /></svg>,
  bubble: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M4 5h16v11H9l-5 4z" /></svg>,
  send: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="1.9" {...p}><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z" /></svg>,
  shield: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M12 3l7 3v5.5c0 4.4-3 8.2-7 9.5-4-1.3-7-5.1-7-9.5V6z" /><path d="M9 12l2 2 4-4" /></svg>,
  cash: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="3" y="6.5" width="18" height="11" rx="2" /><circle cx="12" cy="12" r="2.2" /></svg>,
  receipt: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z" /><path d="M9 8h6M9 11.5h6M9 15h3.5" /></svg>,
  clock: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5V12l3 2" /></svg>,
  doc: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></svg>,
  personCheck: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><circle cx="9.5" cy="8" r="3.5" /><path d="M3 20c.7-3.5 3.3-5.5 6.5-5.5 1.6 0 3 .5 4.1 1.3M15.5 12.5l2 2 3.5-3.5" /></svg>,
  lock: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  phone: (p: P) => <svg viewBox="0 0 24 24" width="16" height="16" {...svg} {...p}><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18h2" /></svg>,
  mail: (p: P) => <svg viewBox="0 0 24 24" width="16" height="16" {...svg} {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3.5 6l8.5 7 8.5-7" /></svg>,
  cloud: (p: P) => <svg viewBox="0 0 24 24" width="22" height="22" {...svg} {...p}><path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8M12 20v-8M9 14.5l3-3 3 3" /></svg>,
  trash: (p: P) => <svg viewBox="0 0 24 24" width="16" height="16" {...svg} {...p}><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" /></svg>,
  chevron: (p: P) => <svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="2" {...p}><path d="M6 9l6 6 6-6" /></svg>,
};
const Star = ({ filled, ...p }: P & { filled: boolean }) => (
  <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true" {...p}>
    <path
      d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.3L12 17.1l-5.7 3.1 1.2-6.3-4.7-4.4 6.4-.8z"
      fill={filled ? '#f59e0b' : 'currentColor'}
      stroke={filled ? '#f59e0b' : 'none'}
      strokeLinejoin="round"
    />
  </svg>
);
const SmallStars = ({ value }: { value: number }) => (
  <span className="fb-mini-stars" aria-label={`${value} of 5 stars`}>
    {[1, 2, 3, 4, 5].map((n) => (
      <svg key={n} viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <path
          d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.3L12 17.1l-5.7 3.1 1.2-6.3-4.7-4.4 6.4-.8z"
          fill={n <= value ? '#f59e0b' : 'none'}
          stroke={n <= value ? '#f59e0b' : '#d1d5db'}
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      </svg>
    ))}
  </span>
);


// The server sends the categories; these only pick an icon for the known codes' words.
const CATEGORY_ICONS: [RegExp, (p: P) => ReactElement][] = [
  [/refund|payment/i, Ic.cash],
  [/charge|bill|invoice/i, Ic.receipt],
  [/delay|time|slow/i, Ic.clock],
  [/report/i, Ic.report],
  [/document|upload/i, Ic.doc],
  [/conduct|associate|\bba\b|\bbd\b/i, Ic.personCheck],
  [/account|login|password/i, Ic.lock],
  [/service/i, Ic.spark],
  [/dashboard|app|portal/i, Ic.grid],
  [/wallet|pay/i, Ic.wallet],
];
const categoryIcon = (c: FeedbackCategory) =>
  CATEGORY_ICONS.find(([re]) => re.test(`${c.code} ${c.label}`))?.[1] ?? Ic.bubble;
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const STATUS_CLASS: Record<string, string> = { success: 'green', warning: 'amber', info: 'blue', neutral: 'grey', danger: 'red' };

interface Form {
  kind: FeedbackKind;
  rating: number;
  category: string;
  service: string;
  message: string;
  subject: string;
  blocking: boolean;
  contact: 'phone' | 'email';
  attachment: File | null;
  confirm: boolean;
}

const EMPTY: Form = {
  kind: 'feedback', rating: 0, category: '', service: '', message: '',
  subject: '', blocking: false, contact: 'phone', attachment: null, confirm: false,
};

type Errors = Partial<Record<'rating' | 'category' | 'subject' | 'message' | 'confirm', string>>;

function validate(form: Form, options: FeedbackOptions): Errors {
  const grievance = form.kind === 'grievance';
  const trimmed = form.message.trim();
  const errors: Errors = {};
  if (!grievance && form.rating === 0) errors.rating = 'Choose a rating.';
  if (!form.category) errors.category = grievance ? 'Choose what the grievance is about.' : 'Choose what your feedback is about.';
  if (grievance && !form.subject.trim()) errors.subject = 'Give your grievance a short subject.';
  if (grievance ? trimmed.length < options.grievance_message_min : !trimmed) {
    errors.message = grievance ? `Describe it in at least ${options.grievance_message_min} characters.` : 'Write a few words.';
  }
  if (grievance && !form.confirm) errors.confirm = 'Please confirm the details are accurate.';
  return errors;
}

/* ---------- New ---------- */
function NewForm({ form, setForm, errors, options, services, contactInfo, disabled }: {
  form: Form;
  setForm: (f: (prev: Form) => Form) => void;
  errors: Errors;
  options: FeedbackOptions;
  services: { mine: { code: string; name: string }[]; others: { code: string; name: string }[] };
  contactInfo: { phone: string; email: string | null };
  disabled: boolean;
}) {
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const grievance = form.kind === 'grievance';
  const categories = grievance ? options.grievance_categories : options.feedback_areas;
  const chosen = categories.find((c) => c.code === form.category);
  const priority = grievance && chosen?.priority ? raise(chosen.priority, form.blocking) : null;
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileError, setFileError] = useState('');

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    const problem = attachmentProblem(file, options);
    setFileError(problem ?? '');
    if (!problem) set({ attachment: file });
  };

  return (
    <fieldset disabled={disabled} style={{ border: 0, minWidth: 0 }}>
      <div className="fb-kinds" role="radiogroup" aria-label="What would you like to do?">
        <button type="button" role="radio" aria-checked={!grievance} className={`fb-kind ${!grievance ? 'active' : ''}`}
          onClick={() => set({ kind: 'feedback', category: '' })}>
          <span className="fb-kind-icon"><Ic.smile /></span>
          <span className="fb-kind-text">
            <strong>Share feedback</strong>
            <span>Tell us what&apos;s working and what we can do better.</span>
          </span>
          {!grievance && <Ic.tick className="fb-kind-tick" />}
        </button>
        <button type="button" role="radio" aria-checked={grievance} className={`fb-kind ${grievance ? 'active' : ''}`}
          onClick={() => set({ kind: 'grievance', category: '' })}>
          <span className="fb-kind-icon"><Ic.flag /></span>
          <span className="fb-kind-text">
            <strong>Raise a grievance <em className="fb-priority">Priority</em></strong>
            <span>Report a problem. We handle these first.</span>
          </span>
          {grievance && <Ic.tick className="fb-kind-tick" />}
        </button>
      </div>

      {grievance && (
        <p className="fb-banner">
          <Ic.shield />
          <span>
            Every grievance gets a ticket number and goes straight to our support team, who will respond within
            {' '}<b>{hoursText(options.sla_hours.URGENT)}</b> for urgent issues and <b>{hoursText(options.sla_hours.NORMAL)}</b> at most.
          </span>
        </p>
      )}

      {!grievance && (
        <fieldset className="fb-field">
          <legend className="fb-label">How was your experience? *</legend>
          <div className="fb-stars" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" role="radio" aria-checked={form.rating === n}
                aria-label={`${n} star${n > 1 ? 's' : ''}`} className="fb-star" onClick={() => set({ rating: n })}>
                <Star filled={n <= form.rating} />
              </button>
            ))}
            <span className="fb-rating-text">{form.rating ? RATING_LABELS[form.rating - 1] : 'Tap a star'}</span>
          </div>
          {errors.rating && <p className="fb-error">{errors.rating}</p>}
        </fieldset>
      )}

      <fieldset className="fb-field">
        <legend className="fb-label">{grievance ? 'What is it about? *' : 'What is your feedback about? *'}</legend>
        <div className="fb-topics">
          {categories.map((c) => {
            const Icon = categoryIcon(c);
            return (
              <button key={c.code} type="button" aria-pressed={form.category === c.code}
                className={`fb-topic ${form.category === c.code ? 'active' : ''}`} onClick={() => set({ category: c.code })}>
                <Icon /> <span>{c.label}</span>
                {c.priority === 'URGENT' && <i className="fb-urgent" title="Handled first" aria-label="Urgent" />}
              </button>
            );
          })}
        </div>
        {errors.category && <p className="fb-error">{errors.category}</p>}
      </fieldset>

      <div className="fb-field">
        <label htmlFor="fb-service" className="fb-label">Related service (optional)</label>
        <select id="fb-service" className="fb-select" value={form.service} onChange={(e) => set({ service: e.target.value })}>
          <option value="">Not about one service</option>
          {services.mine.length > 0 && (
            <optgroup label="My services">
              {services.mine.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </optgroup>
          )}
          {services.others.length > 0 && (
            <optgroup label="Other services">
              {services.others.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </optgroup>
          )}
        </select>
      </div>

      {grievance && (
        <div className="fb-field">
          <label htmlFor="fb-subject" className="fb-label">Subject *</label>
          <input id="fb-subject" className={`fb-input ${errors.subject ? 'error' : ''}`} maxLength={options.subject_max}
            placeholder="e.g. Charged twice for Geo Check" value={form.subject} onChange={(e) => set({ subject: e.target.value })} />
          {errors.subject && <p className="fb-error">{errors.subject}</p>}
        </div>
      )}

      <div className="fb-field">
        <label htmlFor="fb-msg" className="fb-label">{grievance ? 'Describe the problem *' : 'Your feedback *'}</label>
        <div className={`fb-text-wrap ${errors.message ? 'error' : ''}`}>
          <textarea id="fb-msg" className="fb-text" rows={5} maxLength={options.message_max}
            placeholder={grievance ? 'What went wrong, and when?' : 'What did you like? What could be better?'}
            value={form.message} onChange={(e) => set({ message: e.target.value })} />
          <span className="fb-count">
            {grievance && form.message.trim().length < options.grievance_message_min
              ? `${form.message.trim().length}/${options.grievance_message_min} min`
              : `${form.message.length}/${options.message_max}`}
          </span>
        </div>
        {errors.message && <p className="fb-error">{errors.message}</p>}
      </div>

      {grievance && (
        <>
          <label className="fb-check-card">
            <input type="checkbox" checked={form.blocking} onChange={(e) => set({ blocking: e.target.checked })} />
            <span>
              <strong>This is blocking my loan application</strong>
              <span>We will move it up the queue.</span>
            </span>
          </label>

          {priority && (
            <p className="fb-priority-line">
              <span className={`fb-status ${STATUS_CLASS[PRIORITY_TONE[priority]]}`}>{PRIORITY_LABEL[priority]}</span>
              {' '}· response within <b>{hoursText(options.sla_hours[priority])}</b>
            </p>
          )}

          <fieldset className="fb-field">
            <legend className="fb-label">How should we contact you?</legend>
            <div className="fb-contact" role="radiogroup" aria-label="Contact method">
              {([
                { id: 'phone', label: 'Phone', icon: Ic.phone, value: contactInfo.phone },
                ...(contactInfo.email ? [{ id: 'email', label: 'Email', icon: Ic.mail, value: contactInfo.email }] : []),
              ] as { id: Form['contact']; label: string; icon: (p: P) => ReactElement; value: string }[]).map((c) => (
                <button key={c.id} type="button" role="radio" aria-checked={form.contact === c.id}
                  className={form.contact === c.id ? 'active' : ''} onClick={() => set({ contact: c.id })}>
                  <strong><c.icon /> {c.label}</strong>
                  <span>{c.value}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="fb-field">
            <span className="fb-label">Attachment <span className="fb-optional">(optional)</span></span>
            {form.attachment ? (
              <div className="fb-file">
                <Ic.doc />
                <span className="fb-file-name" title={form.attachment.name}>{form.attachment.name}</span>
                <span className="fb-file-size">{fileSize(form.attachment.size)}</span>
                <button type="button" aria-label="Remove attachment" onClick={() => set({ attachment: null })}><Ic.trash /></button>
              </div>
            ) : (
              <div className={`fb-drop ${dragOver ? 'over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]); }}>
                <Ic.cloud />
                <p>Drag a file here or <button type="button" className="fb-browse" onClick={() => fileRef.current?.click()}>browse</button></p>
                <span>PDF, PNG or JPG, up to {fileSize(options.attachment_max_bytes)}. A receipt or screenshot helps.</span>
              </div>
            )}
            <input ref={fileRef} type="file" accept={options.attachment_types.join(',')} hidden
              onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ''; }} />
            {fileError && <p className="fb-error">{fileError}</p>}
          </div>

          <label className={`fb-check-card ${errors.confirm ? 'error' : ''}`}>
            <input type="checkbox" checked={form.confirm} onChange={(e) => set({ confirm: e.target.checked })} />
            <span><span className="fb-declare">The details above are accurate to the best of my knowledge.</span></span>
          </label>
          {errors.confirm && <p className="fb-error">{errors.confirm}</p>}
        </>
      )}
    </fieldset>
  );
}

/* ---------- My submissions ---------- */
function Submissions({ items, highlight, serviceName }: {
  items: FeedbackItem[]; highlight: FeedbackReceipt | null; serviceName: (code: string) => string;
}) {
  const [filter, setFilter] = useState<'all' | FeedbackKind>('all');
  const [openId, setOpenId] = useState<string | null>(highlight?.ticket_ref ?? null);
  const list = items.filter((i) => filter === 'all' || i.kind === filter);

  return (
    <>
      {highlight && (
        <p className="fb-done" role="status">
          <Ic.tick />
          <span>
            Sent. Your reference is <b>{highlight.ticket_ref}</b>
            {highlight.due_at && <> · we respond by {fmtDate(highlight.due_at)}</>}.
            {highlight.acknowledgement_emailed && ' A copy is in your email.'}
          </span>
        </p>
      )}
      <div className="fb-filter" role="tablist" aria-label="Show">
        {([['all', 'All'], ['grievance', 'Grievances'], ['feedback', 'Feedbacks']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={filter === id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <p className="fb-empty">Nothing here yet.</p>
      ) : (
        <ul className="fb-subs">
          {list.map((i) => {
            const open = openId === i.ticket_ref;
            return (
              <li key={i.ticket_ref} className={`fb-sub ${open ? 'open' : ''}`}>
                <button type="button" className="fb-sub-head" aria-expanded={open} onClick={() => setOpenId(open ? null : i.ticket_ref)}>
                  <span className={`fb-sub-icon ${i.kind}`}>{i.kind === 'grievance' ? <Ic.flag /> : <Ic.smile />}</span>
                  <span className="fb-sub-text">
                    <span className="fb-sub-id">
                      {i.ticket_ref} {i.kind === 'feedback' && i.rating ? <SmallStars value={i.rating} /> : null}
                    </span>
                    <strong>{i.kind === 'grievance' && i.subject ? i.subject : i.category_label}</strong>
                    <span>{i.kind === 'grievance' ? 'Grievance' : 'Feedback'} · {fmtDate(i.created_at)}</span>
                  </span>
                  <Ic.chevron className={`fb-sub-chev ${open ? 'up' : ''}`} />
                </button>
                {open && (
                  <div className="fb-sub-body">
                    <dl>
                      <div><dt>Status</dt><dd><span className={`fb-status ${STATUS_CLASS[STATUS_TONE[i.status]]}`}>{STATUS_LABEL[i.status]}</span></dd></div>
                      {i.service_code && <div><dt>Service</dt><dd>{serviceName(i.service_code)}</dd></div>}
                      {i.kind === 'grievance' && <div><dt>About</dt><dd>{i.category_label}</dd></div>}
                      {i.priority && (
                        <div><dt>Priority</dt><dd><span className={`fb-status ${STATUS_CLASS[PRIORITY_TONE[i.priority]]}`}>{PRIORITY_LABEL[i.priority]}</span></dd></div>
                      )}
                      {i.blocking && <div><dt>Blocking</dt><dd className="fb-blocking">Blocking loan application</dd></div>}
                      {i.due_at && i.kind === 'grievance' && <div><dt>Respond by</dt><dd>{fmtDate(i.due_at)}</dd></div>}
                      {i.attachment_name && <div><dt>Attachment</dt><dd>{i.attachment_name}</dd></div>}
                    </dl>
                    <p>{i.message}</p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/* ---------- Button + popup ---------- */
/**
 * Feedback & grievance (the mobile twin of the web FeedbackDialog): feedback
 * with a rating, or a grievance that gets a ticket, a priority ("blocking my
 * loan" raises it) and goes to the support team. Categories, limits and
 * response times come from the server.
 */
export default function FeedbackButton({ services }: { services: CustomerService[] }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'new' | 'mine'>('new');
  const [form, setFormState] = useState<Form>(EMPTY);
  const [tried, setTried] = useState(false);
  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const options = useFeedbackOptions(open);
  const mineQuery = useMyFeedback(open);
  const submit = useSubmitFeedback();
  const profile = useMyProfile().data;
  const catalog = useCatalog().data;
  const toast = useMToast();
  const close = useCallback(() => { if (!submit.isPending) setOpen(false); }, [submit.isPending]);
  useSheet(open, close);

  const setForm = (f: (prev: Form) => Form) => { setFormState(f); setReadError(null); };
  const items = mineQuery.data?.items ?? [];
  const grievance = form.kind === 'grievance';
  const errors = options.data && tried ? validate(form, options.data) : {};

  const mineCodes = services.filter((s) => s.opted || s.requested).map((s) => s.code);
  const serviceList = {
    mine: services.filter((s) => mineCodes.includes(s.code)).map((s) => ({ code: s.code, name: s.name })),
    others: (catalog?.services ?? []).filter((s) => !s.parent && !mineCodes.includes(s.code)).map((s) => ({ code: s.code, name: s.name })),
  };
  const serviceName = (code: string) =>
    services.find((s) => s.code === code)?.name ?? catalog?.services.find((s) => s.code === code)?.name ?? code;
  const email = profile?.email_address && profile.email_address.toUpperCase() !== 'NA' ? profile.email_address : null;
  const contactInfo = { phone: profile ? phone(profile) : '–', email };

  const start = () => {
    setFormState(EMPTY);
    setTried(false);
    setReceipt(null);
    setReadError(null);
    submit.reset();
    setTab('new');
    setOpen(true);
  };

  const send = async () => {
    if (!options.data) return;
    setTried(true);
    if (Object.keys(validate(form, options.data)).length) {
      scrollRef.current?.querySelector('.fb-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    let attachment = null;
    if (grievance && form.attachment) {
      try {
        attachment = {
          filename: form.attachment.name,
          content_type: attachmentType(form.attachment),
          data_base64: await readBase64(form.attachment),
        };
      } catch {
        setReadError('The file could not be read. Please choose it again.');
        return;
      }
    }
    const message = form.message.trim();
    submit.mutate(
      grievance
        ? {
            kind: 'grievance', category: form.category, service_code: form.service || null, subject: form.subject.trim(),
            message, blocking: form.blocking, preferred_contact: form.contact, attachment, confirm_accurate: form.confirm,
          }
        : { kind: 'feedback', category: form.category, service_code: form.service || null, rating: form.rating, message },
      {
        onSuccess: (res) => {
          toast.success(res.kind === 'grievance' ? `Grievance ${res.ticket_ref} raised` : 'Thank you for your feedback');
          setReceipt(res);
          setFormState(EMPTY);
          setTried(false);
          setTab('mine');
          scrollRef.current?.scrollTo({ top: 0 });
        },
      },
    );
  };

  return (
    <>
      <button type="button" className="fb-fab" onClick={start}>
        <span className="fb-fab-icon"><Ic.chat width="18" height="18" /></span>
        Feedback / grievance
      </button>

      {open && (
        <div className="fb-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="fb-sheet" role="dialog" aria-modal="true" aria-labelledby="fb-title">
            <div className="fb-top">
              <div className="fb-title-row">
                <span className="fb-logo"><Ic.chat width="24" height="24" /></span>
                <div>
                  <p className="fb-eyebrow">We&apos;re listening</p>
                  <h2 id="fb-title">Feedback &amp; grievance</h2>
                </div>
                <button type="button" className="fb-close" aria-label="Close" onClick={close}>
                  <Ic.close />
                </button>
              </div>
              <div className="fb-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'new'} className={tab === 'new' ? 'active' : ''}
                  onClick={() => { setTab('new'); setReceipt(null); }}>
                  <Ic.pencil /> New
                </button>
                <button type="button" role="tab" aria-selected={tab === 'mine'} className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}>
                  <Ic.history /> My submissions {mineQuery.data && <em>{items.length}</em>}
                </button>
              </div>
            </div>

            <div className="fb-scroll" ref={scrollRef}>
              {tab === 'new' ? (
                options.isPending ? <Loading /> : options.isError ? (
                  <ErrorState error={options.error} onRetry={() => void options.refetch()} title="Couldn't load the form" />
                ) : (
                  <>
                    <NewForm form={form} setForm={setForm} errors={errors} options={options.data} services={serviceList}
                      contactInfo={contactInfo} disabled={submit.isPending} />
                    {readError && <p className="fb-error">{readError}</p>}
                    {submit.isError && <div className="fb-gap"><Notice tone="danger">{errorText(submit.error)}</Notice></div>}
                  </>
                )
              ) : mineQuery.isPending ? (
                <Loading label="Loading your submissions…" />
              ) : mineQuery.isError ? (
                <ErrorState error={mineQuery.error} onRetry={() => void mineQuery.refetch()} />
              ) : (
                <Submissions key={receipt?.ticket_ref ?? 'list'} items={items} highlight={receipt} serviceName={serviceName} />
              )}
            </div>

            {tab === 'new' && options.data && (
              <div className="fb-foot">
                <p>{grievance ? "You'll get a ticket number to track it." : 'Your feedback helps us improve LAS.'}</p>
                <div className="fb-foot-btns">
                  <button type="button" className="fb-cancel" onClick={close} disabled={submit.isPending}>Cancel</button>
                  <button type="button" className="fb-send" onClick={() => void send()} disabled={submit.isPending}>
                    <Ic.send /> {submit.isPending ? 'Sending…' : grievance ? 'Raise grievance' : 'Send feedback'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
