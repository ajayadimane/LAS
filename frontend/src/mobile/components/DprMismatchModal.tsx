import { useConfirmCustomerPaid } from '@/api/services';
import { UpiQr, upiLink } from '@/components/ui/UpiQr';
import { UPI_ID } from '@/data/catalog';
import { MISMATCH_COPY, type NameMismatchFlow } from '@/lib/dprMismatch';
import { inr } from '@/lib/format';
import InfoModal from './InfoModal';
import './DprMismatchModal.css';

/**
 * "This DPR does not name the customer" (src/lib/dprMismatch.ts), mobile
 * layout; same steps as the web DprMismatchDialog. `onProceed` re-sends the
 * file with acceptNameMismatch; `bd` (the BA's upload) adds "Customer has
 * paid", which settles the due and then proceeds.
 */
export default function DprMismatchModal({ flow, busy, onProceed, bd }: {
  flow: NameMismatchFlow;
  busy: boolean;
  onProceed: () => void;
  bd?: { bdId: string; personId: string };
}) {
  const p = flow.pending;
  if (!p) return null;
  const title = p.paying ? MISMATCH_COPY.paying.title : MISMATCH_COPY[p.kind].title;
  return (
    <InfoModal open title={title} onClose={flow.close}>
      {!p.paying ? (
        <>
          <p className="dm-text">{p.message}</p>
          <div className="dm-actions">
            <button type="button" className="no" disabled={busy} onClick={flow.close}>{MISMATCH_COPY[p.kind].no}</button>
            <button type="button" className="yes" disabled={busy} onClick={p.kind === 'confirm' ? onProceed : flow.pay}>
              {busy ? 'Uploading…' : MISMATCH_COPY[p.kind].yes}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="dm-qr">
            {p.amountDue !== null && <UpiQr text={upiLink(UPI_ID, p.amountDue, 'LAS DPR analysis')} size={170} />}
            <span>
              {p.amountDue !== null
                ? <>Pay <b>{inr(p.amountDue)}</b> to {UPI_ID} with any UPI app.</>
                : <>Pay the amount still due for this service to {UPI_ID} with any UPI app.</>}
            </span>
          </div>
          {bd ? (
            <BdConfirmPaid bd={bd} dueService={p.dueService} busy={busy} onPaid={onProceed} onCancel={flow.close} />
          ) : (
            <>
              <p className="dm-note">{MISMATCH_COPY.customerWaits}</p>
              <div className="dm-actions"><button type="button" className="no" onClick={flow.close}>Close</button></div>
            </>
          )}
        </>
      )}
    </InfoModal>
  );
}

function BdConfirmPaid({ bd, dueService, busy, onPaid, onCancel }: {
  bd: { bdId: string; personId: string };
  dueService: string | null;
  busy: boolean;
  onPaid: () => void;
  onCancel: () => void;
}) {
  const confirm = useConfirmCustomerPaid(bd.bdId, bd.personId);
  const working = busy || confirm.isPending;
  return (
    <>
      <p className="dm-note">{MISMATCH_COPY.bdConfirm}</p>
      {confirm.isError && <p className="dm-err">Could not record the payment. Please try again.</p>}
      <div className="dm-actions">
        <button type="button" className="no" disabled={working} onClick={onCancel}>Cancel</button>
        <button type="button" className="yes" disabled={working || !dueService}
          onClick={() => dueService && confirm.mutate([dueService], { onSuccess: onPaid })}>
          {confirm.isPending ? 'Confirming…' : busy ? 'Uploading…' : 'Customer has paid'}
        </button>
      </div>
    </>
  );
}
