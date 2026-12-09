import type { ReactNode } from 'react';

/**
 * A service's icon as a crisp vector glyph in a tinted tile. The design's PNGs
 * carry their own frame with a small glyph, so inside our tiles they showed a
 * frame within a frame (and went blank under a white-out filter).
 */
type Look = { tone: string; glyph: ReactNode };

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const LOOKS: Record<string, Look> = {
  DPR_GENERATION: { tone: 'green', glyph: <><path {...P} d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path {...P} d="M14 3v5h5M9 13h6M9 17h6" /></> },
  DPR_ANALYSIS: { tone: 'blue', glyph: <><rect {...P} x="3.5" y="3.5" width="17" height="17" rx="3" /><path {...P} d="M8 16v-3M12 16V8M16 16v-5" /></> },
  GEO_CHECK: { tone: 'violet', glyph: <><path {...P} d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z" /><circle {...P} cx="12" cy="10" r="2.4" /></> },
  VALUE_ADDITION: { tone: 'teal', glyph: <><path {...P} d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" /><path {...P} d="M9 12l2 2 4-4" /></> },
  DOC_VERIFICATION: { tone: 'amber', glyph: <><rect {...P} x="5" y="4" width="14" height="17" rx="2" /><path {...P} d="M9 4V3h6v1M9 12l2 2 4-4M9 17h6" /></> },
  DPR_REANALYSIS: { tone: 'blue', glyph: <><path {...P} d="M20 11a8 8 0 1 0-2.3 5.7" /><path {...P} d="M20 5v6h-6" /></> },
  DPR_CORRECTION: { tone: 'rose', glyph: <><path {...P} d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z" /><path {...P} d="M14 6l3 3" /></> },
};
const FALLBACK: Look = LOOKS.DPR_GENERATION;

export function ServiceIcon({ code, size = 44, className = '' }: { code: string; size?: number; className?: string }) {
  const look = LOOKS[code] ?? FALLBACK;
  const glyph = Math.round(size * 0.52);
  return (
    <span className={`m-svc-icon tone-${look.tone} ${className}`} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 24 24" width={glyph} height={glyph}>{look.glyph}</svg>
    </span>
  );
}
