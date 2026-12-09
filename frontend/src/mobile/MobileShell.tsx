import type { ReactNode } from "react";
import { MToastProvider } from "./ui/Toast";
import "./mobile.css";

/** The phone-width frame every mobile screen renders inside. */
export default function MobileShell({ children }: { children: ReactNode }) {
  return (
    <MToastProvider>
      <div className="m-app app-frame">{children}</div>
    </MToastProvider>
  );
}
