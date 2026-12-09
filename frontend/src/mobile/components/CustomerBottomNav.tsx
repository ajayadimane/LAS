import type { SVGProps } from 'react';
import { NavLink } from 'react-router-dom';
import { paths } from '@/routes';
import CustomerModals, { useCustomerSheet, type CustomerSheet } from './CustomerModals';
import passbookIcon from '../images/passbook_icon.png';
import billingIcon from '../images/billing_icon.png';
import profileIcon from '../images/Name_Icon.png';
import './CustomerBottomNav.css';

const DashboardIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" {...p}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="1" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1" />
  </svg>
);

// Passbook and Profile open popups; Dashboard and Billing are pages.
export default function CustomerBottomNav() {
  const { sheet, open } = useCustomerSheet();

  const pageClass = ({ isActive }: { isActive: boolean }) => `cbn-item ${isActive && !sheet ? 'active' : ''}`;
  const sheetButton = (name: CustomerSheet, label: string, img: string) => (
    <button
      type="button"
      className={`cbn-item ${sheet === name ? 'active' : ''}`}
      aria-haspopup="dialog"
      onClick={() => open(name)}
    >
      <span className="cbn-icon"><img src={img} alt="" /></span>
      {label}
    </button>
  );

  return (
    <>
      <nav className="cbn" aria-label="Main">
        <NavLink to={paths.customerDashboard} end className={pageClass}>
          <span className="cbn-icon"><DashboardIcon /></span>
          Dashboard
        </NavLink>
        {sheetButton('passbook', 'Passbook', passbookIcon)}
        <NavLink to={paths.customerBilling} className={pageClass}>
          <span className="cbn-icon"><img src={billingIcon} alt="" /></span>
          Billing
        </NavLink>
        {sheetButton('profile', 'Profile', profileIcon)}
      </nav>
      <CustomerModals />
    </>
  );
}
