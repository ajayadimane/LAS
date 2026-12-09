import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { lazy, useEffect } from "react";
import { RedirectIfSignedIn, RequireRole, SessionExpiryWatcher } from "@/auth/AuthContext";
import ResetPassword from "@/pages/auth/ResetPassword";
import SignIn from "@/pages/auth/SignIn";
import AddCustomer from "@/pages/bd/AddCustomer";
import BdBilling from "@/pages/bd/BdBilling";
import BdCustomers from "@/pages/bd/BdCustomers";
import BdDashboard from "@/pages/bd/BdDashboard";
import CustomerPreview from "@/pages/bd/CustomerPreview";
import CustomerBilling from "@/pages/customer/CustomerBilling";
import CustomerHome from "@/pages/customer/CustomerHome";
import { Responsive } from "@/mobile/Responsive";
import { paths } from "@/routes";

// Phone screens (src/mobile): loaded only when the mobile layout is used.
const MLogin = lazy(() => import("@/mobile/pages/Login"));
const MResetPassword = lazy(() => import("@/mobile/pages/ResetPassword"));
const MBdDashboard = lazy(() => import("@/mobile/pages/bae/BaeDashboard"));
const MBdCustomers = lazy(() => import("@/mobile/pages/bae/CustomerDirectory"));
const MCustomerHome = lazy(() => import("@/mobile/pages/customer/CustomerDashboard"));
const MCustomerBilling = lazy(() => import("@/mobile/pages/customer/Billing"));
const MBdBilling = lazy(() => import("@/mobile/pages/bae/BaeBilling"));
const MBdAddCustomer = lazy(() => import("@/mobile/pages/bae/AddCustomer"));
const MBdCustomer = lazy(() => import("@/mobile/pages/bae/CustomerView"));

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <SessionExpiryWatcher />
      <Routes>
        <Route path={paths.signIn} element={<RedirectIfSignedIn><Responsive web={<SignIn />} mobile={<MLogin />} /></RedirectIfSignedIn>} />
        <Route path={paths.resetPassword} element={<RedirectIfSignedIn><Responsive web={<ResetPassword />} mobile={<MResetPassword />} /></RedirectIfSignedIn>} />
        <Route path={paths.customerDashboard} element={<RequireRole role="customer"><Responsive web={<CustomerHome />} mobile={<MCustomerHome />} /></RequireRole>} />
        <Route path={paths.customerBilling} element={<RequireRole role="customer"><Responsive web={<CustomerBilling />} mobile={<MCustomerBilling />} /></RequireRole>} />
        <Route path={paths.bdDashboard} element={<RequireRole role="bd"><Responsive web={<BdDashboard />} mobile={<MBdDashboard />} /></RequireRole>} />
        <Route path={paths.bdCustomers} element={<RequireRole role="bd"><Responsive web={<BdCustomers />} mobile={<MBdCustomers />} /></RequireRole>} />
        <Route path={paths.bdBilling} element={<RequireRole role="bd"><Responsive web={<BdBilling />} mobile={<MBdBilling />} /></RequireRole>} />
        <Route path={paths.bdAddCustomer} element={<RequireRole role="bd"><Responsive web={<AddCustomer />} mobile={<MBdAddCustomer />} /></RequireRole>} />
        <Route path={paths.bdCustomer()} element={<RequireRole role="bd"><Responsive web={<CustomerPreview />} mobile={<MBdCustomer />} /></RequireRole>} />
        <Route path="*" element={<Navigate to={paths.signIn} replace />} />
      </Routes>
    </>
  );
}
