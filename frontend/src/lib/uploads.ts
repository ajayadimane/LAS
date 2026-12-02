import { useCatalog, type UploadLimits } from "@/api/services";

/**
 * Document upload limits. The middleware's DOCUMENT_MAX_BYTES and
 * DOCUMENT_ALLOWED_TYPES arrive with the service catalogue; until it has
 * loaded (or if it fails) these defaults, matching the backend's, apply.
 * The server checks again either way.
 */
export const DEFAULT_UPLOAD_LIMITS: UploadLimits = {
  max_bytes: 15 * 1024 * 1024,
  allowed_types: ["application/pdf", "image/jpeg", "image/png"],
};

const MB = 1024 * 1024;

export const useUploadLimits = (): UploadLimits => useCatalog().data?.uploads ?? DEFAULT_UPLOAD_LIMITS;

/** "15 MB" */
export const sizeLabel = (bytes: number) => `${Number((bytes / MB).toFixed(1))} MB`;

const NAMES: Record<string, string> = { "application/pdf": "PDF", "image/jpeg": "JPEG", "image/png": "PNG" };

/** "PDF, JPEG or PNG" */
export function formatsLabel(types: string[]) {
  const names = types.map((t) => NAMES[t] ?? t.split("/").pop()!.toUpperCase());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] ?? "";
}

/** For an <input accept>: the MIME types plus their usual extensions. */
export const acceptAttr = (types: string[]) =>
  [...types, ...(types.includes("image/jpeg") ? [".jpg", ".jpeg"] : []), ...(types.includes("image/png") ? [".png"] : []),
    ...(types.includes("application/pdf") ? [".pdf"] : [])].join(",");

/** Why this file cannot be uploaded, or null if it can. */
export function fileProblem(file: File, limits: UploadLimits): string | null {
  if (!limits.allowed_types.includes(file.type)) return `“${file.name}” is not a ${formatsLabel(limits.allowed_types)} file.`;
  if (file.size > limits.max_bytes) {
    return `“${file.name}” is ${(file.size / MB).toFixed(1)} MB. The limit is ${sizeLabel(limits.max_bytes)}; compress it or upload a smaller scan.`;
  }
  return null;
}

/** Busy text for a DPR upload: the server reads it and checks it names the
 * customer before accepting it (a scanned DPR takes longer). */
export const DPR_CHECKING = "Checking the DPR…";
