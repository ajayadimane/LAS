import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  useFeedbackOptions,
  useMyFeedback,
  useSubmitFeedback,
  type CustomerProfile,
  type FeedbackCategory,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackOptions,
  type FeedbackReceipt,
  type FeedbackStatus,
  type GrievancePriority,
} from "@/api/customer";
import type { CustomerService } from "@/api/services";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Input, Textarea } from "@/components/ui/Input";
import { StatusPill, type Tone } from "@/components/ui/StatusPill";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";

/**
 * Feedback & grievance (user, 2026-12-02). A side sheet with two tabs:
 *   - New: feedback (rating, area, note) or a grievance (category, subject,
 *     description, "blocking my loan", preferred contact, one attachment).
 *     A grievance gets a ticket, a priority and a resolve-by time; the server
 *     decides them, the form only previews the same rule.
 *   - My submissions: what the customer has sent, with each grievance's status.
 */

type Tab = "new" | "mine";

interface Props {
  open: boolean;
  onClose: () => void;
  profile: CustomerProfile | undefined;
  services: CustomerService[];
}

const PRIORITY_ORDER: GrievancePriority[] = ["NORMAL", "HIGH", "URGENT"];
const PRIORITY_TONE: Record<GrievancePriority, Tone> = { URGENT: "danger", HIGH: "warning", NORMAL: "info" };
const PRIORITY_LABEL: Record<GrievancePriority, string> = { URGENT: "Urgent", HIGH: "High", NORMAL: "Normal" };
const STATUS_TONE: Record<FeedbackStatus, Tone> = { OPEN: "info", IN_PROGRESS: "warning", RESOLVED: "success", CLOSED: "neutral" };
const STATUS_LABEL: Record<FeedbackStatus, string> = { OPEN: "Open", IN_PROGRESS: "In progress", RESOLVED: "Resolved", CLOSED: "Closed" };
const RATING_LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"];

const CATEGORY_ICONS: Record<string, IconName> = {
  PAYMENT: "banknote",
  WRONG_CHARGE: "receipt",
  SERVICE_DELAY: "clock",
  REPORT: "report",
  DOCUMENTS: "file",
  BA_CONDUCT: "usercheck",
  ACCOUNT: "lock",
  OTHER: "message",
  SERVICES: "sparkle",
  PAYMENTS: "wallet",
  REPORTS: "report",
  DASHBOARD: "grid",
  BA_SUPPORT: "users",
};

function raise(p: GrievancePriority, blocking: boolean): GrievancePriority {
  return PRIORITY_ORDER[Math.min(PRIORITY_ORDER.indexOf(p) + (blocking ? 1 : 0), PRIORITY_ORDER.length - 1)];
}

function hoursText(h: number) {
  if (h < 24) return `${h % 1 ? h.toFixed(1) : h} hours`;
  const d = h / 24;
  return `${d % 1 ? d.toFixed(1) : d} day${d === 1 ? "" : "s"}`;
}

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const date = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

function fileSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function FeedbackDialog({ open, onClose, profile, services }: Props) {
  const [tab, setTab] = useState<Tab>("new");
  const options = useFeedbackOptions(open);
  const mine = useMyFeedback(open);
  const count = mine.data?.items.length;
  // Re-mounting the form on every open clears it; a submitted form stays on
  // its receipt until the customer closes or starts again.
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) { setTab("new"); setFormKey((k) => k + 1); }
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="Feedback and grievance"
        className="sheet relative flex h-full w-full max-w-xl flex-col bg-background shadow-2xl">
        <header className="border-b bg-gradient-to-br from-accent to-card px-5 pb-0 pt-5 sm:px-7">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-cta">
                <Icon name="message" className="h-6 w-6" />
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">We're listening</p>
                <h2 className="text-xl font-extrabold tracking-tight">Feedback &amp; grievance</h2>
              </div>
            </div>
            <button aria-label="Close" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
          <div role="tablist" aria-label="Feedback views" className="mt-4 flex gap-1">
            <TabButton active={tab === "new"} onClick={() => setTab("new")} icon="pencil">New</TabButton>
            <TabButton active={tab === "mine"} onClick={() => setTab("mine")} icon="history">
              My submissions{count ? <span className="ml-1 rounded-full bg-primary/10 px-1.5 text-[11px] text-primary">{count}</span> : null}
            </TabButton>
          </div>
        </header>

        {tab === "new" ? (
          options.data ? (
            <NewForm key={formKey} options={options.data} profile={profile} services={services}
              onViewMine={() => setTab("mine")} onAnother={() => setFormKey((k) => k + 1)} onClose={onClose} />
          ) : (
            <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-7">
              {options.isError ? (
                <LoadError message={options.error.message} onRetry={() => options.refetch()} />
              ) : (
                <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-2xl bg-muted" />)}</div>
              )}
            </div>
          )
        ) : (
          <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-7">
            <MySubmissions query={mine} onNew={() => setTab("new")} />
          </div>
        )}
      </aside>
    </div>
  );
}

function TabButton({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: IconName; children: ReactNode }) {
  return (
    <button role="tab" aria-selected={active} onClick={onClick}
      className={cn(
        "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 pb-3 pt-1 text-sm font-semibold transition-colors",
        active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}>
      <Icon name={icon} className="h-4 w-4" />{children}
    </button>
  );
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-5 py-4 text-sm">
      <span className="text-destructive">{message}</span>
      <Button variant="outline" size="sm" className="rounded-lg" onClick={onRetry}>Try again</Button>
    </div>
  );
}

// --- New ------------------------------------------------------------------

interface NewFormProps {
  options: FeedbackOptions;
  profile: CustomerProfile | undefined;
  services: CustomerService[];
  onViewMine: () => void;
  onAnother: () => void;
  onClose: () => void;
}

function NewForm({ options, profile, services, onViewMine, onAnother, onClose }: NewFormProps) {
  const toast = useToast();
  const submit = useSubmitFeedback();
  const [kind, setKind] = useState<FeedbackKind>("feedback");
  const [tried, setTried] = useState(false);
  const [receipt, setReceipt] = useState<FeedbackReceipt | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // Feedback
  const [rating, setRating] = useState(0);
  const [area, setArea] = useState("");
  // Grievance
  const [category, setCategory] = useState("");
  const [subject, setSubject] = useState("");
  const [blocking, setBlocking] = useState(false);
  const email = profile?.email_address && profile.email_address.toUpperCase() !== "NA" ? profile.email_address : null;
  const [contact, setContact] = useState<"phone" | "email">("phone");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Both
  const [service, setService] = useState("");
  const [message, setMessage] = useState("");

  const grievance = kind === "grievance";
  const categories = grievance ? options.grievance_categories : options.feedback_areas;
  const chosen = categories.find((c) => c.code === (grievance ? category : area));
  const priority = grievance && chosen?.priority ? raise(chosen.priority, blocking) : null;
  const trimmed = message.trim();

  const errors = {
    rating: !grievance && rating === 0 && "Choose a rating.",
    category: !chosen && (grievance ? "Choose what the grievance is about." : "Choose what your feedback is about."),
    subject: grievance && !subject.trim() && "Give your grievance a short subject.",
    message: grievance
      ? trimmed.length < options.grievance_message_min && `Describe it in at least ${options.grievance_message_min} characters.`
      : !trimmed && "Write a few words.",
    confirm: grievance && !confirm && "Please confirm the details are accurate.",
  };
  const valid = !Object.values(errors).some(Boolean) && !fileError;
  const show = (k: keyof typeof errors) => (tried ? errors[k] : false);

  const pickFile = (f: File | null) => {
    setFileError(null);
    if (!f) { setFile(null); return; }
    const type = f.type === "image/jpg" ? "image/jpeg" : f.type;
    if (!options.attachment_types.includes(type)) { setFileError("Attach a PDF, PNG or JPG file."); return; }
    if (f.size > options.attachment_max_bytes) { setFileError(`The file is larger than ${fileSize(options.attachment_max_bytes)}.`); return; }
    setFile(f);
  };

  const send = async () => {
    setTried(true);
    if (!valid) {
      bodyRef.current?.querySelector("[data-invalid='true']")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    let attachment = null;
    if (grievance && file) {
      try {
        attachment = { filename: file.name, content_type: file.type === "image/jpg" ? "image/jpeg" : file.type, data_base64: await readBase64(file) };
      } catch {
        setFileError("The file could not be read. Please choose it again.");
        return;
      }
    }
    submit.mutate(
      grievance
        ? {
            kind, category, service_code: service || null, subject: subject.trim(), message: trimmed, blocking,
            preferred_contact: contact, attachment, confirm_accurate: confirm,
          }
        : { kind, category: area, service_code: service || null, rating, message: trimmed },
      {
        onSuccess: (res) => {
          setReceipt(res);
          toast(res.kind === "grievance" ? `Grievance ${res.ticket_ref} raised` : "Thank you for your feedback", "success");
          bodyRef.current?.scrollTo({ top: 0 });
        },
      },
    );
  };

  if (receipt) return <Receipt receipt={receipt} emailed={receipt.acknowledgement_emailed} onViewMine={onViewMine} onAnother={onAnother} onClose={onClose} />;

  return (
    <>
      <div ref={bodyRef} className="flex-1 space-y-6 overflow-y-auto px-5 py-6 sm:px-7">
        {/* What kind */}
        <section aria-label="What would you like to do?" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <KindCard active={!grievance} onClick={() => { setKind("feedback"); setTried(false); }} icon="smile" title="Share feedback"
            text="Tell us what's working and what we can do better." />
          <KindCard active={grievance} onClick={() => { setKind("grievance"); setTried(false); }} icon="flag" title="Raise a grievance"
            text="Report a problem. We handle these first." badge="Priority" />
        </section>

        {grievance ? (
          <p className="flex items-start gap-2.5 rounded-xl border border-info-foreground/15 bg-info/60 px-4 py-3 text-xs text-info-foreground">
            <Icon name="shieldcheck" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Every grievance gets a ticket number and goes straight to our support team, who will contact you within{" "}
              <b>{hoursText(options.sla_hours.URGENT)}</b> for urgent issues and <b>{hoursText(options.sla_hours.NORMAL)}</b> at most.
            </span>
          </p>
        ) : null}

        {/* Rating (feedback) */}
        {!grievance && (
          <section data-invalid={!!show("rating")}>
            <p className="text-sm font-semibold">How was your experience? *</p>
            <StarRating value={rating} onChange={setRating} />
            {show("rating") && <p className="mt-1.5 text-xs text-destructive">{show("rating")}</p>}
          </section>
        )}

        {/* Category */}
        <section data-invalid={!!show("category")}>
          <p className="text-sm font-semibold">{grievance ? "What is it about? *" : "What is your feedback about? *"}</p>
          <div className={cn("mt-2 grid gap-2", grievance ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2 sm:grid-cols-3")}>
            {categories.map((c) => (
              <CategoryChip key={c.code} category={c} active={c.code === (grievance ? category : area)} showPriority={grievance}
                onClick={() => (grievance ? setCategory(c.code) : setArea(c.code))} />
            ))}
          </div>
          {show("category") && <p className="mt-1.5 text-xs text-destructive">{show("category")}</p>}
        </section>

        {/* Related service */}
        {services.length > 0 && (
          <Field label="Related service (optional)" htmlFor="fb-service">
            <select id="fb-service" value={service} onChange={(e) => setService(e.target.value)}
              className="field h-11 w-full rounded-xl border border-input bg-card px-3 text-sm">
              <option value="">Not about one service</option>
              {services.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
            </select>
          </Field>
        )}

        {grievance && (
          <Field label="Subject" htmlFor="fb-subject" required error={show("subject")}>
            <div data-invalid={!!show("subject")}>
              <Input id="fb-subject" className="h-11" value={subject} maxLength={options.subject_max}
                placeholder="e.g. Charged twice for Geo Check" onChange={(e) => setSubject(e.target.value)} />
            </div>
          </Field>
        )}

        <Field label={grievance ? "Describe the problem" : "Your feedback"} htmlFor="fb-message" required error={show("message")}>
          <div data-invalid={!!show("message")} className="relative">
            <Textarea id="fb-message" rows={grievance ? 6 : 5} value={message} maxLength={options.message_max}
              className="resize-y pb-7"
              placeholder={grievance
                ? "What happened, when, and what you expected. Include amounts or reference numbers if you have them."
                : "What did you like? What could be better?"}
              onChange={(e) => setMessage(e.target.value)} />
            <span className={cn("pointer-events-none absolute bottom-2.5 right-3 text-[11px] tabular-nums",
              grievance && trimmed.length < options.grievance_message_min ? "text-muted-foreground" : "text-muted-foreground/70")}>
              {grievance && trimmed.length < options.grievance_message_min
                ? `${trimmed.length}/${options.grievance_message_min} min`
                : `${message.length}/${options.message_max}`}
            </span>
          </div>
        </Field>

        {grievance && (
          <>
            {/* Blocking + live priority */}
            <label className={cn("flex cursor-pointer items-start gap-3 rounded-2xl border px-4 py-3.5 transition-colors",
              blocking ? "border-danger-foreground/30 bg-danger/40" : "hover:bg-muted/50")}>
              <input type="checkbox" className="check mt-0.5" checked={blocking} onChange={(e) => setBlocking(e.target.checked)} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">This is blocking my loan application</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">We will move it up the queue.</span>
              </span>
            </label>
            {priority && (
              <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
                <span className="text-muted-foreground">Priority</span>
                <StatusPill tone={PRIORITY_TONE[priority]} dot>{PRIORITY_LABEL[priority]}</StatusPill>
                <span className="text-muted-foreground">· response within <b className="text-foreground">{hoursText(options.sla_hours[priority])}</b></span>
              </div>
            )}

            {/* Preferred contact */}
            <div>
              <p className="text-sm font-semibold">How should we contact you?</p>
              <div role="radiogroup" aria-label="Preferred contact" className="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                {(["phone", "email"] as const).map((c) => {
                  const disabled = c === "email" && !email;
                  const value = c === "phone" ? profile?.mobile_number : email;
                  return (
                    <button key={c} role="radio" aria-checked={contact === c} disabled={disabled} onClick={() => setContact(c)}
                      className={cn("flex min-w-0 flex-col items-center rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-50",
                        contact === c ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                      <span className="inline-flex items-center gap-1.5"><Icon name={c === "phone" ? "phone" : "mail"} className="h-4 w-4" />{c === "phone" ? "Phone" : "Email"}</span>
                      <span className="max-w-full truncate text-[11px] font-normal">{value ?? "Not on record"}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Attachment */}
            <div>
              <p className="text-sm font-semibold">Attachment <span className="font-normal text-muted-foreground">(optional)</span></p>
              {file ? (
                <div className="mt-2 flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                    <Icon name={file.type === "application/pdf" ? "file" : "clip"} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{file.name}</span>
                    <span className="text-xs text-muted-foreground">{fileSize(file.size)}</span>
                  </span>
                  <button aria-label="Remove attachment" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" onClick={() => pickFile(null)}>
                    <Icon name="x" />
                  </button>
                </div>
              ) : (
                <DropZone accept={options.attachment_types.join(",")} maxText={fileSize(options.attachment_max_bytes)} onFile={pickFile} />
              )}
              {fileError && <p className="mt-1.5 text-xs text-destructive">{fileError}</p>}
            </div>

            <label data-invalid={!!show("confirm")}
              className={cn("flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3.5", show("confirm") && "border-destructive/50")}>
              <input type="checkbox" className="check mt-0.5" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
              <span className="text-sm">The details above are accurate to the best of my knowledge.</span>
            </label>
          </>
        )}

        {submit.isError && (
          <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2.5 text-sm font-medium text-destructive">{submit.error.message}</p>
        )}
      </div>

      <footer className="flex items-center justify-between gap-3 border-t bg-card px-5 py-4 sm:px-7">
        <p className="hidden text-xs text-muted-foreground sm:block">
          {grievance ? "You'll get a ticket number to track it." : "Your feedback helps us improve LAS."}
        </p>
        <div className="flex flex-1 justify-end gap-2 sm:flex-none">
          <Button variant="outline" className="rounded-xl" onClick={onClose}>Cancel</Button>
          <Button className="rounded-xl shadow-cta" disabled={submit.isPending} onClick={send}>
            <Icon name="send" className="h-4 w-4" />
            {submit.isPending ? "Sending…" : grievance ? "Raise grievance" : "Send feedback"}
          </Button>
        </div>
      </footer>
    </>
  );
}

function KindCard({ active, onClick, icon, title, text, badge }: {
  active: boolean; onClick: () => void; icon: IconName; title: string; text: string; badge?: string;
}) {
  return (
    <button aria-pressed={active} onClick={onClick}
      className={cn("relative flex items-start gap-3 rounded-2xl border-2 p-4 text-left transition-all",
        active ? "border-primary bg-accent shadow-card" : "border-border bg-card hover:border-primary/40 hover:bg-muted/40")}>
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors",
        active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
        <Icon name={icon} className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-2 text-sm font-bold">
          {title}
          {badge && <span className="rounded-full bg-danger px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-danger-foreground">{badge}</span>}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{text}</span>
      </span>
      {active && <Icon name="checkcircle" className="absolute right-3 top-3 h-4 w-4 text-primary" />}
    </button>
  );
}

function StarRating({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <div role="radiogroup" aria-label="Rating" className="flex gap-1" onMouseLeave={() => setHover(0)}>
        {RATING_LABELS.map((label, i) => {
          const n = i + 1;
          return (
            <button key={n} role="radio" aria-checked={value === n} aria-label={`${n} – ${label}`}
              onMouseEnter={() => setHover(n)} onFocus={() => setHover(n)} onBlur={() => setHover(0)} onClick={() => onChange(n)}
              className="rounded-lg p-1 transition-transform hover:scale-110">
              <svg viewBox="0 0 24 24" className={cn("h-8 w-8 transition-colors", n <= shown ? "text-amber-400" : "text-muted-foreground/30")}
                fill="currentColor" aria-hidden="true">
                <path d="M11.53 2.3a.53.53 0 0 1 .95 0l2.31 4.68a2.12 2.12 0 0 0 1.6 1.16l5.16.76a.53.53 0 0 1 .3.9l-3.74 3.64a2.12 2.12 0 0 0-.61 1.88l.88 5.14a.53.53 0 0 1-.77.56l-4.62-2.43a2.12 2.12 0 0 0-1.97 0L6.4 21.01a.53.53 0 0 1-.77-.56l.88-5.13a2.12 2.12 0 0 0-.61-1.88L2.16 9.8a.53.53 0 0 1 .29-.9l5.17-.76a2.12 2.12 0 0 0 1.6-1.16z" />
              </svg>
            </button>
          );
        })}
      </div>
      <span className="text-sm font-semibold text-muted-foreground">{shown ? RATING_LABELS[shown - 1] : "Tap a star"}</span>
    </div>
  );
}

function CategoryChip({ category, active, showPriority, onClick }: {
  category: FeedbackCategory; active: boolean; showPriority: boolean; onClick: () => void;
}) {
  const p = category.priority;
  return (
    <button aria-pressed={active} onClick={onClick}
      className={cn("flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors",
        active ? "border-primary bg-accent font-semibold text-accent-foreground" : "bg-card hover:border-primary/40 hover:bg-muted/40")}>
      <Icon name={CATEGORY_ICONS[category.code] ?? "message"} className={cn("h-4 w-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
      <span className="min-w-0 flex-1 truncate">{category.label}</span>
      {showPriority && p && p !== "NORMAL" && (
        <span title={`${PRIORITY_LABEL[p]} priority`}
          className={cn("h-2 w-2 shrink-0 rounded-full", p === "URGENT" ? "bg-danger-foreground" : "bg-warning-foreground")} />
      )}
    </button>
  );
}

function DropZone({ accept, maxText, onFile }: { accept: string; maxText: string; onFile: (f: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0] ?? null); }}
      className={cn("mt-2 flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors",
        over ? "border-primary bg-accent" : "border-input bg-card")}>
      <Icon name="cloudupload" className="h-6 w-6 text-muted-foreground" />
      <p className="text-sm">
        Drag a file here or{" "}
        <button className="font-semibold text-primary underline-offset-2 hover:underline" onClick={() => input.current?.click()}>browse</button>
      </p>
      <p className="text-xs text-muted-foreground">PDF, PNG or JPG, up to {maxText}. A receipt or screenshot helps.</p>
      <input ref={input} type="file" accept={accept} className="sr-only" tabIndex={-1}
        onChange={(e) => { onFile(e.target.files?.[0] ?? null); e.target.value = ""; }} />
    </div>
  );
}

function Receipt({ receipt, emailed, onViewMine, onAnother, onClose }: {
  receipt: FeedbackReceipt; emailed: boolean; onViewMine: () => void; onAnother: () => void; onClose: () => void;
}) {
  const toast = useToast();
  const grievance = receipt.kind === "grievance";
  const copy = () => {
    navigator.clipboard?.writeText(receipt.ticket_ref).then(() => toast("Ticket number copied"), () => undefined);
  };
  return (
    <>
      <div className="flex flex-1 flex-col items-center overflow-y-auto px-5 py-10 text-center sm:px-7">
        <span className="cta-pop flex h-16 w-16 items-center justify-center rounded-full bg-success text-success-foreground shadow-card">
          <Icon name="check" className="h-8 w-8" />
        </span>
        <h3 className="mt-5 text-2xl font-extrabold tracking-tight">{grievance ? "Grievance raised" : "Thank you!"}</h3>
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
          {grievance
            ? "Our support team has your grievance and will contact you."
            : "We read every piece of feedback. It helps us make LAS better for you."}
        </p>

        <div className="mt-6 w-full max-w-sm rounded-2xl border bg-card p-5 text-left shadow-card">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{grievance ? "Ticket number" : "Reference"}</p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="font-mono text-lg font-bold tracking-tight">{receipt.ticket_ref}</span>
            <button onClick={copy} aria-label="Copy ticket number" className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              <Icon name="copy" />
            </button>
          </div>
          {grievance && receipt.priority && (
            <dl className="mt-4 space-y-2 border-t pt-4 text-sm">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Priority</dt>
                <dd><StatusPill tone={PRIORITY_TONE[receipt.priority]} dot>{PRIORITY_LABEL[receipt.priority]}</StatusPill></dd>
              </div>
              {receipt.due_at && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">We'll respond by</dt>
                  <dd className="font-semibold">{dateTime(receipt.due_at)}</dd>
                </div>
              )}
            </dl>
          )}
        </div>
        {grievance && emailed && (
          <p className="mt-4 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="mail" className="h-3.5 w-3.5" /> A confirmation has been sent to your email.
          </p>
        )}
        <button className="mt-6 text-sm font-semibold text-primary hover:underline" onClick={onAnother}>Send something else</button>
      </div>
      <footer className="flex justify-end gap-2 border-t bg-card px-5 py-4 sm:px-7">
        <Button variant="outline" className="rounded-xl" onClick={onViewMine}><Icon name="history" className="h-4 w-4" /> My submissions</Button>
        <Button className="rounded-xl" onClick={onClose}>Done</Button>
      </footer>
    </>
  );
}

// --- My submissions ----------------------------------------------------------

function MySubmissions({ query, onNew }: { query: ReturnType<typeof useMyFeedback>; onNew: () => void }) {
  const items = query.data?.items;
  const [filter, setFilter] = useState<"all" | FeedbackKind>("all");
  const shown = useMemo(() => items?.filter((i) => filter === "all" || i.kind === filter) ?? [], [items, filter]);

  if (query.isPending) {
    return <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-2xl bg-muted" />)}</div>;
  }
  if (query.isError) return <LoadError message={query.error.message} onRetry={() => query.refetch()} />;
  if (!items?.length) {
    return (
      <div className="flex flex-col items-center rounded-2xl border border-dashed px-6 py-12 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground"><Icon name="ticket" className="h-6 w-6" /></span>
        <p className="mt-4 font-semibold">Nothing sent yet</p>
        <p className="mt-1 text-sm text-muted-foreground">Feedback and grievances you send will appear here with their status.</p>
        <Button className="mt-5 rounded-xl" onClick={onNew}><Icon name="plus" className="h-4 w-4" /> Send feedback or a grievance</Button>
      </div>
    );
  }
  const openCount = items.filter((i) => i.kind === "grievance" && (i.status === "OPEN" || i.status === "IN_PROGRESS")).length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-xl bg-muted p-1 text-sm">
          {(["all", "grievance", "feedback"] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}
              className={cn("rounded-lg px-3 py-1.5 font-semibold capitalize transition-colors",
                filter === f ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {f === "all" ? "All" : `${f}s`}
            </button>
          ))}
        </div>
        {openCount > 0 && <StatusPill tone="info" icon="clock">{openCount} open grievance{openCount === 1 ? "" : "s"}</StatusPill>}
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">No {filter}s yet.</p>
      ) : (
        <ul className="space-y-3">{shown.map((i) => <SubmissionCard key={i.ticket_ref} item={i} />)}</ul>
      )}
    </div>
  );
}

function SubmissionCard({ item }: { item: FeedbackItem }) {
  const [open, setOpen] = useState(false);
  const grievance = item.kind === "grievance";
  const overdue = grievance && item.due_at && (item.status === "OPEN" || item.status === "IN_PROGRESS") && new Date(item.due_at) < new Date();
  return (
    <li className="overflow-hidden rounded-2xl border bg-card shadow-card">
      <button aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-3 p-4 text-left hover:bg-muted/30">
        <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
          grievance ? "bg-danger text-danger-foreground" : "bg-accent text-accent-foreground")}>
          <Icon name={grievance ? "flag" : "smile"} className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-xs font-semibold text-muted-foreground">{item.ticket_ref}</span>
            {grievance ? (
              <StatusPill tone={STATUS_TONE[item.status]} dot>{STATUS_LABEL[item.status]}</StatusPill>
            ) : (
              item.rating && (
                <span className="inline-flex items-center gap-0.5 text-amber-500" aria-label={`${item.rating} of 5 stars`}>
                  {Array.from({ length: item.rating }, (_, n) => <Icon key={n} name="star" className="h-3 w-3" />)}
                </span>
              )
            )}
            {grievance && item.priority && item.priority !== "NORMAL" && (
              <StatusPill tone={PRIORITY_TONE[item.priority]}>{PRIORITY_LABEL[item.priority]}</StatusPill>
            )}
          </span>
          <span className="mt-1 block truncate text-sm font-semibold">{item.subject ?? item.category_label}</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {grievance ? item.category_label : "Feedback"} · {date(item.created_at)}
            {grievance && item.due_at && (item.status === "OPEN" || item.status === "IN_PROGRESS") && (
              <span className={cn(overdue && "font-semibold text-destructive")}> · {overdue ? "was due" : "respond by"} {dateTime(item.due_at)}</span>
            )}
          </span>
        </span>
        <Icon name="chevron" className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="border-t bg-muted/20 px-4 py-3 text-sm">
          <p className="whitespace-pre-wrap break-words">{item.message}</p>
          {item.attachment_name && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Icon name="clip" className="h-3.5 w-3.5" />{item.attachment_name}</p>
          )}
        </div>
      )}
    </li>
  );
}
