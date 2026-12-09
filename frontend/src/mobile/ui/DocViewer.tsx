import { useEffect, useState } from "react";
import { fetchFile, saveBlob } from "@/api/client";
import { errorText } from "./States";
import { useSheet } from "./useSheet";

/**
 * Full-screen viewer for an authenticated document (uploaded file or report
 * PDF). Same rule as the web DocumentPreview: only PDF / JPEG / PNG render,
 * from a blob re-typed to that type; anything else is offered as a download.
 */
const PREVIEWABLE = ["application/pdf", "image/jpeg", "image/png"];

export function DocViewer({ path, name, onClose }: { path: string | null; name: string; onClose: () => void }) {
  const [file, setFile] = useState<{ blob: Blob; url: string | null; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useSheet(path !== null, onClose);

  useEffect(() => {
    if (!path) return;
    let url: string | null = null;
    let cancelled = false;
    setFile(null);
    setError(null);
    fetchFile(path).then(
      ({ blob, name: served }) => {
        if (cancelled) return;
        const type = blob.type.split(";")[0].trim();
        url = PREVIEWABLE.includes(type) ? URL.createObjectURL(new Blob([blob], { type })) : null;
        setFile({ blob, url, name: served ?? name });
      },
      (e: unknown) => !cancelled && setError(errorText(e, "Could not open the document.")),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, name]);

  if (path === null) return null;
  const isPdf = file?.blob.type.startsWith("application/pdf");
  return (
    <div className="m-viewer" role="dialog" aria-modal="true" aria-label={file?.name ?? name}>
      <header>
        <span>{file?.name ?? name}</span>
        {file && (
          <button type="button" onClick={() => saveBlob(file.blob, file.name)}>
            Download
          </button>
        )}
        <button type="button" onClick={onClose}>
          Close
        </button>
      </header>
      {error ? (
        <div className="m-viewer-body">
          <p style={{ color: "#b91c1c", padding: 20, fontSize: 14 }}>{error}</p>
        </div>
      ) : !file ? (
        <div className="m-viewer-body">
          <div className="m-spinner" />
        </div>
      ) : file.url ? (
        isPdf ? (
          <iframe src={file.url} title={file.name} />
        ) : (
          <div className="m-viewer-body">
            <img src={file.url} alt={file.name} />
          </div>
        )
      ) : (
        <div className="m-viewer-body">
          <p style={{ padding: 20, fontSize: 14, color: "#374151" }}>This file type can't be previewed. Use Download to open it.</p>
        </div>
      )}
    </div>
  );
}
