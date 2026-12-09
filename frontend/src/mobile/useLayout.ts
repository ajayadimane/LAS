import { useSyncExternalStore } from "react";

/**
 * Which layout to render: the colleague's phone screens (src/mobile) or the
 * web dashboard. Phones (< 768 px wide) get mobile. `?layout=mobile|web` in
 * any URL overrides that and is remembered; `?layout=auto` forgets it.
 */
export type Layout = "mobile" | "web";

const KEY = "las.layout";
const QUERY = "(max-width: 767px)";

function readOverride(): Layout | null {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("layout");
    if (fromUrl === "mobile" || fromUrl === "web") localStorage.setItem(KEY, fromUrl);
    else if (fromUrl === "auto") localStorage.removeItem(KEY);
    const saved = localStorage.getItem(KEY);
    return saved === "mobile" || saved === "web" ? saved : null;
  } catch {
    return null;
  }
}

const override = readOverride();
const media = typeof window !== "undefined" ? window.matchMedia(QUERY) : null;

function subscribe(fn: () => void) {
  media?.addEventListener("change", fn);
  return () => media?.removeEventListener("change", fn);
}

const current = (): Layout => override ?? (media?.matches ? "mobile" : "web");

export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current);
}
