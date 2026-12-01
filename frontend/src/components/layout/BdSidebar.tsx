import { useNavigate } from "react-router-dom";
import { useSession } from "@/auth/AuthContext";
import { clearSession } from "@/auth/session";
import { AppSidebar, type NavItem } from "@/components/layout/AppSidebar";
import { paths } from "@/routes";

export type BdPage = "dashboard" | "customers" | "billing";

/** The Business Associate's sidebar, shared by every BA page. */
export function BdSidebar({ active }: { active: BdPage }) {
  const navigate = useNavigate();
  const session = useSession()!; // RequireRole guarantees a BD session
  const item = (page: BdPage, label: string, icon: NavItem["icon"], to: string): NavItem =>
    ({ label, icon, active: active === page, onClick: () => navigate(to) });
  const items: NavItem[] = [
    item("dashboard", "Dashboard", "grid", paths.bdDashboard),
    item("customers", "Customers", "users", paths.bdCustomers),
    item("billing", "Billing & invoices", "receipt", paths.bdBilling),
  ];
  return <AppSidebar roleLabel="BA workspace" userName="Business Associate" userPhone={`ID ${session.userId}`} items={items} onSignOut={clearSession} />;
}
