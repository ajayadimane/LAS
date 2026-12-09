import { useState, type ReactElement, type ReactNode, type SVGProps } from 'react';
import type { CustomerService, Pricing } from '@/api/services';
import { currentGuideStep } from '@/components/CustomerGuide';
import { inrShort } from '@/lib/format';
import { discountText, gstText } from '@/lib/pricing';
import './HowItWorks.css';

type P = SVGProps<SVGSVGElement>;
const svg = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.8 } as const;
const I = {
  compass: (p: P) => (<svg viewBox="0 0 24 24" width="22" height="22" {...svg} strokeWidth="2" {...p}><circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-5 2 2-5z" /></svg>),
  card: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M7 14l3-3 2.5 2.5L17 9" /></svg>),
  rupee: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M7 5h10M7 9.5h10M10 5c3.5 0 5 1.5 5 4.5S13 14 10 14H8l7 6" /></svg>),
  person: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><circle cx="9.5" cy="8" r="3.5" /><path d="M3 20c.7-3.5 3.3-5.5 6.5-5.5 1.6 0 3 .5 4.1 1.3M15.5 12.5l2 2 3.5-3.5" /></svg>),
  upload: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8M12 20v-8M9 14.5l3-3 3 3" /></svg>),
  chart: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M4 4v16h16" /><path d="M7.5 15l3.5-4 3 2.5 4-5" /></svg>),
  file: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 17v-2M12 17v-4M15 17v-6" /></svg>),
  check: (p: P) => (<svg viewBox="0 0 24 24" width="16" height="16" {...svg} strokeWidth="2.6" {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>),
  chevron: (p: P) => (<svg viewBox="0 0 24 24" width="18" height="18" {...svg} strokeWidth="2" {...p}><path d="M6 9l6 6 6-6" /></svg>),
  bulb: (p: P) => (<svg viewBox="0 0 24 24" width="15" height="15" {...svg} {...p}><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" /></svg>),
  goUpload: (p: P) => (<svg viewBox="0 0 24 24" width="17" height="17" {...svg} strokeWidth="2" {...p}><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></svg>),
};

interface Step {
  title: string;
  icon: (p: P) => ReactElement;
  body: ReactNode;
  tip?: ReactNode;
  action?: boolean;
}

/**
 * "How it works", the mobile twin of the web CustomerGuide: the same six
 * steps, and the step the customer is on worked out from their services
 * (currentGuideStep). Fee wording comes from the catalog's pricing.
 */
export default function HowItWorks({ services, pricing, joiningFee, onGoToMyServices }: {
  services: CustomerService[] | undefined;
  pricing: Pricing | undefined;
  /** Joining fee incl. GST, when the customer has not paid it yet. */
  joiningFee: number | null;
  onGoToMyServices: () => void;
}) {
  const step = services ? currentGuideStep(services) : 0;
  // Open for a new customer, closed once they have a service.
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? step === 1;
  const off = pricing ? discountText(pricing) : null;
  const gst = pricing ? gstText(pricing) : 'GST';

  const steps: Step[] = [
    {
      title: 'Choose a service',
      icon: I.card,
      body: (
        <p>
          Pick a service from <b>Our Services</b> below. Each card shows the fee including {gst}. For DPR Analysis
          you will also be asked for the bank you want to apply to and the name of your project.
        </p>
      ),
    },
    {
      title: 'Choose how to pay',
      icon: I.rupee,
      body: (
        <>
          <p><b>Pay now</b>: scan the UPI QR and pay the full amount{off ? <>, with <b>{off} off</b> the service fee</> : null}.</p>
          <p><b>Pay later</b>: your Business Associate stands guarantor and the service starts now. You pay the full amount later.</p>
          {joiningFee !== null && (
            <p><b>Joining fee now, services later</b>: on your first payment only, pay the joining fee now and the service fee later.</p>
          )}
        </>
      ),
      tip: joiningFee !== null ? <>A one-time joining fee of {inrShort(joiningFee)} (incl. {gst}) is added to your first payment.</> : undefined,
    },
    {
      title: 'Wait for your Business Associate',
      icon: I.person,
      body: (
        <p>
          Your Business Associate confirms your payment, or approves your Pay later request. Until then the
          service&apos;s card shows <b>Waiting for BA</b>.
        </p>
      ),
    },
    {
      title: 'Upload your documents',
      icon: I.upload,
      body: (
        <p>
          Once confirmed, open the service&apos;s card and press <b>Upload</b>. PDF, JPG or PNG files are accepted. If
          your documents are rejected, upload them again.
        </p>
      ),
      tip: 'Documents are locked once they are approved.',
      action: true,
    },
    {
      title: 'Track the progress',
      icon: I.chart,
      body: (
        <p>
          Each service moves through <b>Upload → Approval → Analysis → Report</b>. The progress bar and status on the
          service&apos;s card show where it is.
        </p>
      ),
    },
    {
      title: 'View your report',
      icon: I.file,
      body: (
        <p>
          When the status says <b>Report ready</b>, open the service&apos;s card and go to <b>Report</b> to read and
          download it.
        </p>
      ),
      tip: 'With Pay later, the report opens once your payment has been received.',
    },
  ];

  return (
    <section className={`hw-card ${shown ? 'open' : ''}`}>
      <button
        type="button"
        className="hw-head"
        aria-expanded={shown}
        aria-controls="hw-steps"
        onClick={() => setOpen(!shown)}
      >
        <span className="hw-head-icon"><I.compass /></span>
        <span className="hw-head-text">
          <strong>How it works</strong>
          <span>
            {step > 0 ? `Step ${step} of ${steps.length}: ${steps[step - 1].title}` : 'From choosing a service to your report, in six steps'}
          </span>
        </span>
        <span className="hw-toggle">
          {shown ? 'Hide guide' : 'Show guide'} <I.chevron className={shown ? 'up' : ''} />
        </span>
      </button>

      {shown && (
        <ol id="hw-steps" className="hw-steps">
          {steps.map((s, i) => {
            const n = i + 1;
            const state = n < step ? 'done' : n === step ? 'current' : 'todo';
            const Icon = s.icon;
            return (
              <li key={s.title} className={`hw-step ${state}`}>
                <div className="hw-step-head">
                  <span className="hw-num">{state === 'done' ? <I.check /> : n}</span>
                  <Icon className="hw-step-icon" />
                  <h3>{s.title}</h3>
                  {state === 'done' && <em className="hw-tag done">Done</em>}
                  {state === 'current' && <em className="hw-tag here">You are here</em>}
                </div>
                <div className="hw-body">{s.body}</div>
                {s.tip && <p className="hw-tip"><I.bulb /> {s.tip}</p>}
                {s.action && (
                  <button type="button" className="hw-go" onClick={onGoToMyServices}>
                    <I.goUpload /> Go to my services
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
