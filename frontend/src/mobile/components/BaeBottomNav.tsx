import { Link, NavLink } from 'react-router-dom';
import { paths } from '@/routes';
import { HomeIcon, PlusIcon, RupeeIcon } from './Icons';
import './BaeBottomNav.css';

export default function BaeBottomNav() {
  return (
    <nav className="bae-nav">
      <NavLink to={paths.bdDashboard} end className={({ isActive }) => `bae-nav-item ${isActive ? 'active' : ''}`}>
        <HomeIcon />
        <span>Home</span>
      </NavLink>

      <Link to={paths.bdAddCustomer} className="bae-nav-fab-wrap">
        <span className="bae-nav-fab"><PlusIcon /></span>
        <span className="bae-nav-fab-label">Add Customer</span>
      </Link>

      <NavLink to={paths.bdBilling} className={({ isActive }) => `bae-nav-item ${isActive ? 'active' : ''}`}>
        <RupeeIcon width="20" height="20" />
        <span>Billing</span>
      </NavLink>
    </nav>
  );
}
