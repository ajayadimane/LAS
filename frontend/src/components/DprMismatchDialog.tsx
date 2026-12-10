import { useConfirmCustomerPaid } from "@/api/services";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { UpiQr, upiLink } from "@/components/ui/UpiQr";
import { UPI_ID } from "@/data/catalog";
import { MISMATCH_COPY, type NameMismatchFlow } from "@/lib/dprMismatch";
import { inrShort } from "@/lib/format";

/**
 * "This DPR does not name the customer" (src/lib/dprMismatch.ts), web layout.
 * `onProceed` re-sends the file with acceptNameMismatch. `bd` (the BA's own
 * upload) adds "Customer has paid", which settles the due and then proceeds;
 * the customer instead waits for their BA to confirm.
 */
export function DprMismatchDialog({ flow, busy, onProceed, bd }: {
  flow: NameMismatchFlow;
  busy: boolean;
  onProceed: () => void;
  bd?: { bdId: string; personId: string };
}) {
  const p = flow.pending;
  if (!p) return null;
  const title = p.paying ? MISMATCH_COPY.paying.title : MISMATCH_COPY[p.kind].title;
  return (
    <Dialog open onClose={flow.close} title={title}>
      {!p.paying ? (
        <>
          <p className="text-sm">{p.message}</p>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="outline" disabled={busy} onClick={flow.close}>{MISMATCH_COPY[p.kind].no}</Button>
            <Button disabled={busy} onClick={p.kind === "confirm" ? onProceed : flow.pay}>
              {busy ? "Uploading…" : MISMATCH_COPY[p.kind].yes}
            </Button>
          </div>
        </>
      ) : (
        <>
          {p.amountDue !== null ? (
            <div className="flex flex-wrap items-center gap-4">
              <UpiQr text={upiLink(UPI_ID, p.amountDue, "LAS DPR analysis")} size={150} />
              <p className="text-sm">
                Pay <b>{inrShort(p.amountDue)}</b> to {UPI_ID} with any UPI app.
              </p>
            </div>
          ) : (
            <p className="text-sm">Pay the amount still due for this service to {UPI_ID} with any UPI app.</p>
          )}
          {bd ? (
            <BdConfirmPaid bd={bd} dueService={p.dueService} busy={busy} onPaid={onProceed} onCancel={flow.close} />
          ) : (
            <>
              <p className="text-xs text-muted-foreground">{MISMATCH_COPY.customerWaits}</p>
              <div className="flex justify-end pt-2"><Button variant="outline" onClick={flow.close}>Close</Button></div>
            </>
          )}
        </>
      )}
    </Dialog>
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
      <p className="text-xs text-muted-foreground">{MISMATCH_COPY.bdConfirm}</p>
      {confirm.isError && <p className="text-xs text-destructive">Could not record the payment. Please try again.</p>}
      <div className="flex flex-wrap justify-end gap-2 pt-2">
        <Button variant="outline" disabled={working} onClick={onCancel}>Cancel</Button>
        <Button disabled={working || !dueService}
          onClick={() => dueService && confirm.mutate([dueService], { onSuccess: onPaid })}>
          {confirm.isPending ? "Confirming…" : busy ? "Uploading…" : "Customer has paid"}
        </Button>
      </div>
    </>
  );
}
