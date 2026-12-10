import type { CustomerServices } from '@/api/services';
import { CloseIcon } from '../../components/Icons';
import { useSheet } from '../../ui/useSheet';
import PaymentOverview from './PaymentOverview';
import './PaymentSheet.css';

/** The Payment Overview card in a bottom sheet (the "Payments" buttons). */
export default function PaymentOverviewSheet({ open, onClose, data, amountDue = 0 }: {
  open: boolean;
  onClose: () => void;
  data: CustomerServices | undefined;
  amountDue?: number;
}) {
  useSheet(open, onClose);
  if (!open) return null;
  return (
    <div className="pay-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pay-sheet" role="dialog" aria-modal="true" aria-labelledby="po-sheet-title">
        <div className="pay-sheet-top">
          <span className="pay-handle" />
          <button type="button" className="pay-close" aria-label="Close" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="pay-scroll">
          <PaymentOverview data={data} viewer="bd" amountDue={amountDue} titleId="po-sheet-title" />
        </div>
      </div>
    </div>
  );
}
