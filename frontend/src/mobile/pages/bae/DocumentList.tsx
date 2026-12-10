import { useRef, useState, type DragEvent } from 'react';
import { documentPath, mainServices, useCustomerServices, useUploadDocument, type CustomerService } from '@/api/services';
import { useReportEtaMinutes } from '@/lib/reportState';
import { bdUploadMessage, uploadState } from '@/lib/serviceProgress';
import { DPR_CHECKING, acceptAttr, fileProblem, formatsLabel, sizeLabel, useUploadLimits } from '@/lib/uploads';
import { FileTextIcon, FileUploadIcon } from '../../components/Icons';
import { DocViewer } from '../../ui/DocViewer';
import { ErrorState, Loading } from '../../ui/States';
import { useMToast } from '../../ui/Toast';
import './CustomerPage.css';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { uploadErrorText, useNameMismatchFlow } from '@/lib/dprMismatch';
import DprMismatchModal from '../../components/DprMismatchModal';

const kb = (bytes: number) => `${Math.max(1, Math.ceil(bytes / 1024))} KB`;

/** The one-line status of a service's document (lib/serviceProgress uploadState). */
const STATE: Record<ReturnType<typeof uploadState>, { text: string; tone: string }> = {
  needed: { text: 'Document needed', tone: 'wait' },
  rejected: { text: 'Rejected: upload a corrected file', tone: 'bad' },
  review: { text: 'Uploaded · under review', tone: 'info' },
  done: { text: 'Uploaded', tone: 'ok' },
  closed: { text: 'Opens once paid', tone: 'off' },
};

const EDGE: Record<ReturnType<typeof uploadState>, string> = { needed: 'amber', rejected: 'red', review: 'blue', done: 'green', closed: 'blue' };

/** One paid service: its status, its file, and one button to choose a file while one is needed. */
function DocumentCard({ bdId, personId, service }: { bdId: string; personId: string; service: CustomerService }) {
  const toast = useMToast();
  const upload = useUploadDocument(bdId, personId);
  const limits = useUploadLimits();
  const eta = useReportEtaMinutes();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const state = uploadState(service);
  const s = STATE[state];
  const canUpload = state === 'needed' || state === 'rejected';

  // A DPR not in the customer's name: asked "analyse it anyway?" (lib/dprMismatch).
  const mismatch = useNameMismatchFlow();
  const send = (file: File, acceptNameMismatch = false) =>
    upload.mutate({ code: service.code, file, acceptNameMismatch }, {
      onSuccess: (res) => { mismatch.close(); toast.success(bdUploadMessage(service, res, eta)); },
      onError: (e) => { mismatch.catch(file, e); },
    });
  const onFile = (file: File | undefined) => {
    if (!file || upload.isPending) return;
    const p = fileProblem(file, limits);
    setProblem(p);
    if (!p) send(file);
  };
  const uploadError = uploadErrorText(upload);
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files?.[0]); };

  return (
    <article className={`cp-svc edge-${EDGE[state]}`} id={`upload-${service.code}`}>
      <div className="cp-svc-top">
        <ServiceIcon code={service.code} />
        <div className="cp-svc-name">
          <h3>{service.name}</h3>
          <span className={`cp-state ${s.tone}`}>{s.text}</span>
        </div>
      </div>

      {service.document && (
        <div className="cp-file">
          <span className="cp-file-icon"><FileTextIcon width="18" height="18" /></span>
          <div><b title={service.document.name}>{service.document.name}</b><small>{kb(service.document.size_bytes)}</small></div>
          <button type="button" className="cp-action ghost" onClick={() => setViewing(true)}>View</button>
        </div>
      )}

      {canUpload && (
        <>
          <button type="button" className={`cp-choose ${drag ? 'drag' : ''}`} disabled={upload.isPending}
            onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}>
            <FileUploadIcon width="18" height="18" />
            {upload.isPending ? (service.analysed ? DPR_CHECKING : 'Uploading…') : state === 'rejected' ? 'Choose a corrected file' : 'Choose file'}
          </button>
          <input ref={input} type="file" accept={acceptAttr(limits.allowed_types)} hidden
            onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          <p className="cp-hint">{formatsLabel(limits.allowed_types)} · up to {sizeLabel(limits.max_bytes)}</p>
        </>
      )}
      {(problem || uploadError) && <p className="cp-err">{problem ?? uploadError}</p>}
      <DprMismatchModal flow={mismatch} busy={upload.isPending} bd={{ bdId, personId }}
        onProceed={() => mismatch.pending && send(mismatch.pending.file, true)} />

      {service.document && (
        <DocViewer path={viewing ? documentPath(bdId, personId, service.code) : null} name={service.document.name}
          onClose={() => setViewing(false)} />
      )}
    </article>
  );
}

/** Documents for the customer's paid services: one file per service (a DPR's analysis starts on upload). */
export default function DocumentList({ bdId, personId, onAddServices }: {
  bdId: string; personId: string; onAddServices?: () => void;
}) {
  const query = useCustomerServices(bdId, personId);
  if (query.isPending) return <Loading label="Loading documents…" />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;

  const paid = mainServices(query.data.services).filter((s) => s.opted);
  if (paid.length === 0) {
    return (
      <>
        <p className="cp-empty">No paid services yet. Documents can be uploaded once a service is paid.</p>
        {onAddServices && <button type="button" className="cp-add" onClick={onAddServices}>Add services</button>}
      </>
    );
  }
  const uploaded = paid.filter((s) => s.document).length;
  return (
    <>
      <div className="cp-progress">
        <strong>{uploaded} of {paid.length} uploaded</strong>
        <p>{uploaded === paid.length ? 'All documents are in.' : 'One file per service.'}</p>
        <div className="cp-bar"><i style={{ width: `${(uploaded / paid.length) * 100}%` }} /></div>
      </div>
      {paid.map((s) => <DocumentCard key={s.code} bdId={bdId} personId={personId} service={s} />)}
    </>
  );
}
