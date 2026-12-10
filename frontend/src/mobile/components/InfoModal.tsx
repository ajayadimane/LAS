import type { ReactNode } from 'react';
import { useSheet } from '../ui/useSheet';
import { CloseIcon } from './Icons';
import './InfoModal.css';

// Small centered dialog with a title and close button.
export default function InfoModal({ open, title, onClose, children }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode;
}) {
  useSheet(open, onClose);

  if (!open) return null;

  return (
    <div className="im-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="im-modal" role="dialog" aria-modal="true" aria-labelledby="im-title">
        <div className="im-head">
          <h2 id="im-title">{title}</h2>
          <button type="button" className="im-close" aria-label="Close" onClick={onClose}>
            <CloseIcon width="20" height="20" />
          </button>
        </div>
        <div className="im-body">{children}</div>
      </div>
    </div>
  );
}
