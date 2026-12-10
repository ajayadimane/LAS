import type { FeedbackOptions, FeedbackStatus, GrievancePriority } from "@/api/customer";
import type { Tone } from "@/components/ui/StatusPill";

/** Feedback & grievance rules shared by the web FeedbackDialog and the mobile sheet. */

export const PRIORITY_ORDER: GrievancePriority[] = ["NORMAL", "HIGH", "URGENT"];
export const PRIORITY_TONE: Record<GrievancePriority, Tone> = { URGENT: "danger", HIGH: "warning", NORMAL: "info" };
export const PRIORITY_LABEL: Record<GrievancePriority, string> = { URGENT: "Urgent", HIGH: "High", NORMAL: "Normal" };
export const STATUS_TONE: Record<FeedbackStatus, Tone> = { OPEN: "info", IN_PROGRESS: "warning", RESOLVED: "success", CLOSED: "neutral" };
export const STATUS_LABEL: Record<FeedbackStatus, string> = { OPEN: "Open", IN_PROGRESS: "In progress", RESOLVED: "Resolved", CLOSED: "Closed" };
export const RATING_LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"];

/** "Blocking my loan" raises a grievance one priority level (the server applies the same rule). */
export function raise(p: GrievancePriority, blocking: boolean): GrievancePriority {
  return PRIORITY_ORDER[Math.min(PRIORITY_ORDER.indexOf(p) + (blocking ? 1 : 0), PRIORITY_ORDER.length - 1)];
}

export function hoursText(h: number) {
  if (h < 24) return `${h % 1 ? h.toFixed(1) : h} hours`;
  const d = h / 24;
  return `${d % 1 ? d.toFixed(1) : d} day${d === 1 ? "" : "s"}`;
}

export function fileSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Some browsers report JPEGs as image/jpg. */
export const attachmentType = (f: File) => (f.type === "image/jpg" ? "image/jpeg" : f.type);

/** Why this file cannot be attached, or null. */
export function attachmentProblem(f: File, options: Pick<FeedbackOptions, "attachment_types" | "attachment_max_bytes">) {
  if (!options.attachment_types.includes(attachmentType(f))) return "Attach a PDF, PNG or JPG file.";
  if (f.size > options.attachment_max_bytes) return `The file is larger than ${fileSize(options.attachment_max_bytes)}.`;
  return null;
}

export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
