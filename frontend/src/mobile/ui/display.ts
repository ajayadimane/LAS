import type { Tone } from "@/components/ui/StatusPill";

/** Small display helpers shared by the mobile screens. */

export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

export function timeAgo(ms: number) {
  const hours = Math.floor((Date.now() - ms) / 3600000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 60) return `${days}d ago`;
  return new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

const AVATARS = ["mint", "blue", "amber", "rose"] as const;
/** A stable avatar colour per customer. */
export function avatarTone(seed: string) {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATARS[h % AVATARS.length];
}

/** The directory's status-pill classes (st-*) for a status tone. */
export const statusTone = (t: Tone) =>
  ({ success: "green", info: "blue", warning: "amber", danger: "red", violet: "violet", neutral: "slate" })[t];
