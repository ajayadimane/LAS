import { useEffect } from "react";

/**
 * What every mobile sheet and modal needs while open: the page behind does
 * not scroll, and Escape closes it. (The colleague's screens each carried a
 * copy of this effect.)
 */
export function useSheet(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
}
