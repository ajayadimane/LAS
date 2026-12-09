import type { PaymentResponse } from '@/api/services';
import { CloseIcon } from '../../components/Icons';
import { useSheet } from '../../ui/useSheet';
import ServicesStep from './ServicesStep';
import './PaymentSheet.css';
import './ServicesStep.css';

/**
 * "Add services" for an existing customer: the services they don't have yet,
 * then the payment. The joining fee is added only if nothing was paid yet
 * (first_payment), exactly as the middleware charges it.
 */
export default function AddServicesSheet({ open, onClose, bdId, personId, opted, firstPayment, blocked, onPaid }: {
  open: boolean;
  onClose: () => void;
  bdId: string;
  personId: string;
  opted: string[];
  firstPayment: boolean;
  blocked?: boolean;
  onPaid: (res: PaymentResponse) => void;
}) {
  useSheet(open, onClose);
  if (!open) return null;
  return (
    <div className="pay-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pay-sheet" role="dialog" aria-modal="true" aria-labelledby="as-title">
        <div className="pay-sheet-top">
          <span className="pay-handle" />
          <button type="button" className="pay-close" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="pay-scroll">
          <section className="pay-card">
            <h2 id="as-title" className="as-title">Add services</h2>
            <p className="as-sub">
              Choose more services for this customer. You&apos;ll collect payment next
              {firstPayment ? ', with the one-time joining fee.' : '; the joining fee is already paid.'}
            </p>
          </section>
          <ServicesStep bdId={bdId} personId={personId} opted={opted} firstPayment={firstPayment} blocked={blocked}
            heading={false} onPaid={onPaid} onBack={onClose} backLabel="Cancel" />
        </div>
      </div>
    </div>
  );
}
