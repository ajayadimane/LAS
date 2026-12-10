import { Suspense, type ReactNode } from "react";
import { useLayout } from "./useLayout";
import MobileShell from "./MobileShell";
import { Loading } from "./ui/States";

/** Renders the web page or its mobile counterpart, by screen size. */
export function Responsive({ web, mobile }: { web: ReactNode; mobile: ReactNode }) {
  const layout = useLayout();
  if (layout === "web") return <>{web}</>;
  return (
    <MobileShell>
      <Suspense fallback={<Loading />}>{mobile}</Suspense>
    </MobileShell>
  );
}
