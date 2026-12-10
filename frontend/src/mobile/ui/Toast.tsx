import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

export type MToastTone = "success" | "error" | "warning" | "info";
interface Item {
  id: number;
  tone: MToastTone;
  title: string;
  body?: string;
}
type Push = (tone: MToastTone, title: string, body?: string) => void;

const Ctx = createContext<Push>(() => undefined);
let seq = 0;

export function MToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const dismiss = (id: number) => setItems((all) => all.filter((t) => t.id !== id));
  const push = useCallback<Push>((tone, title, body) => {
    const id = ++seq;
    setItems((all) => [...all.slice(-2), { id, tone, title, body }]);
    setTimeout(() => dismiss(id), tone === "error" || tone === "warning" ? 8000 : 4500);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="m-toast-host" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`m-toast ${t.tone}`}>
            <div>
              <b>{t.title}</b>
              {t.body}
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              ×
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

/** `const toast = useMToast(); toast.success("Saved")` */
export function useMToast() {
  const push = useContext(Ctx);
  return useMemo(
    () => ({
      success: (title: string, body?: string) => push("success", title, body),
      error: (title: string, body?: string) => push("error", title, body),
      warning: (title: string, body?: string) => push("warning", title, body),
      info: (title: string, body?: string) => push("info", title, body),
    }),
    [push],
  );
}
