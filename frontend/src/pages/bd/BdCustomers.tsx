import { useNavigate } from "react-router-dom";
import { useSession } from "@/auth/AuthContext";
import { BdCustomerList } from "@/components/BdCustomerList";
import { BdSidebar } from "@/components/layout/BdSidebar";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { paths } from "@/routes";

/** Customers: the same list as the dashboard, on its own page with more rows per page. */
export default function BdCustomers() {
  const navigate = useNavigate();
  const session = useSession()!; // RequireRole guarantees a BD session
  return (
    <div className="flex min-h-full flex-col bg-background lg:flex-row">
      <BdSidebar active="customers" />
      <main className="min-w-0 flex-1 px-4 py-8 sm:px-6 lg:px-8 lg:py-8">
        <PageHeader
          title="Customers"
          subtitle="Everyone you have onboarded: their services, payments and documents."
          actions={
            <Button className="cta-pop h-11 rounded-xl" onClick={() => navigate(paths.bdAddCustomer)}>
              <Icon name="plus" className="h-5 w-5" /> Add Customer
            </Button>
          }
        />
        <BdCustomerList bdId={session.userId} pageSize={10} className="mt-6" />
      </main>
    </div>
  );
}
