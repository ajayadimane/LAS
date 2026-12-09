import { useState, type SVGProps } from 'react';
import { mainServices, useCatalog, type PaymentResponse, type ServiceDetails } from '@/api/services';
import { inr, inrShort } from '@/lib/format';
import { ArrowRightIcon } from '../../components/Icons';
import { DetailsFields } from '../../components/DetailsFields';
import { serviceArt } from '../../serviceArt';
import { ErrorState, Loading, Notice } from '../../ui/States';
import PaymentSheet from './PaymentSheet';
import './ServicesStep.css';

function InfoCircle(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

/**
 * Choose services for a customer and take the payment (PaymentSheet). Only
 * services not opted yet are offered; report follow-ups have their own panel.
 * External services (Value Addition) are paid and documented on the partner
 * portal, so they are listed but never charged here.
 */
export default function ServicesStep({ bdId, personId, opted, firstPayment, blocked, onPaid, onBack, backLabel = 'Back to Customer', heading = true }: {
  bdId: string;
  personId: string;
  /** Codes already opted or requested. */
  opted: string[];
  firstPayment: boolean;
  /** A pay-later outcome is unknown: no new payment (payment_in_progress). */
  blocked?: boolean;
  onPaid: (res: PaymentResponse) => void;
  onBack?: () => void;
  backLabel?: string;
  heading?: boolean;
}) {
  const catalog = useCatalog();
  const [selected, setSelected] = useState<string[]>([]);
  const [details, setDetails] = useState<ServiceDetails>({});
  const [error, setError] = useState('');
  const [payOpen, setPayOpen] = useState(false);

  if (catalog.isPending) return <Loading label="Loading services…" />;
  if (catalog.isError) return <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />;

  const available = mainServices(catalog.data.services).filter((s) => !opted.includes(s.code));
  const chosen = available.filter((s) => selected.includes(s.code));
  const inHouse = chosen.filter((s) => !s.external);

  const toggle = (code: string) => {
    setError('');
    setSelected((sel) => (sel.includes(code) ? sel.filter((c) => c !== code) : [...sel, code]));
  };

  const handleNext = () => {
    if (inHouse.length === 0) {
      setError(chosen.length ? 'The chosen service is paid on the partner portal. Choose an LAS service to continue.' : 'Select at least one service to continue');
      return;
    }
    setPayOpen(true);
  };

  return (
    <>
      {heading && (
        <section className="sv-head-card">
          <div className="sv-head-title">
            <span className="sv-num">2</span>
            <h2>Select Services</h2>
          </div>
          <p>Choose the advisory and verification services required for this customer. Prices are before GST; the total is shown at payment.</p>
        </section>
      )}

      {blocked && (
        <Notice tone="warning">
          A payment for this customer was started but its result was not confirmed. Do not pay again: contact support to reconcile it first.
        </Notice>
      )}

      {available.length === 0 ? (
        <p className="sv-error" style={{ color: '#4b5563' }}>Every service is already opted for this customer.</p>
      ) : (
        <div className="sv-list" role="group" aria-label="Services">
          {available.map((s) => {
            const checked = selected.includes(s.code);
            const art = serviceArt(s.code);
            return (
              <div key={s.code} className={`sv-card tone-${art.tone} ${checked ? 'selected' : ''}`} style={{ flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', gap: 'inherit', alignItems: 'flex-start', width: '100%', cursor: 'pointer' }}>
                  <input type="checkbox" className="sv-checkbox" checked={checked} disabled={blocked} onChange={() => toggle(s.code)} />
                  <img src={art.icon} alt="" className="sv-icon" />
                  <div className="sv-content">
                    <div className="sv-title-row">
                      <h3>{s.name}</h3>
                      <span className="sv-price">
                        {inrShort(s.fee)}
                        {!s.external && <small>{inr(s.prices.pay_later.total)} incl. GST</small>}
                      </span>
                    </div>
                    <p className="sv-desc">{s.description}</p>
                    {s.external && (
                      <div className="sv-note">
                        <InfoCircle className="sv-note-icon" />
                        <span>
                          Documents and payment are handled on the{' '}
                          {s.portal_url ? (
                            <a href={s.portal_url} target="_blank" rel="noreferrer" className="sv-note-link" onClick={(e) => e.stopPropagation()}>
                              partner portal
                            </a>
                          ) : 'partner portal'}
                        </span>
                      </div>
                    )}
                  </div>
                </label>
                {checked && !s.external && s.details.length > 0 && (
                  <div className="sv-details" style={{ width: '100%' }}>
                    <DetailsFields service={s} values={details} onChange={setDetails} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="sv-error">{error}</p>}

      <div className="sv-footer">
        {onBack && <button type="button" className="sv-btn-outline" onClick={onBack}>{backLabel}</button>}
        <button type="button" className="sv-btn-primary" disabled={blocked || available.length === 0} onClick={handleNext}>
          Continue to payment <ArrowRightIcon width="16" height="16" />
        </button>
      </div>

      <PaymentSheet
        open={payOpen}
        onClose={() => setPayOpen(false)}
        bdId={bdId}
        personId={personId}
        services={inHouse}
        firstPayment={firstPayment}
        details={details}
        onPaid={(res) => {
          setPayOpen(false);
          setSelected([]);
          setDetails({});
          onPaid(res);
        }}
      />
    </>
  );
}
