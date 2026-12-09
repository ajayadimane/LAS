import { useCallback, useEffect, useRef, useState, type SVGProps } from 'react';
import { useNavigate } from 'react-router-dom';
import { clearSession } from '@/auth/session';
import { paths } from '@/routes';
import { Soon } from '../../ui/States';
import InfoModal from '../../components/InfoModal';
import './BaeUserMenu.css';

const initials = (name: string) =>
  name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'BA';

const Chevron = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);
const PersonIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true" {...p}>
    <circle cx="12" cy="8" r="3.5" />
    <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
  </svg>
);
const LogoutIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
    <path d="M10 16l-4-4 4-4M6 12h10" />
  </svg>
);

/*
 * Avatar + greeting in the BAE dashboard header. Tapping it opens the
 * account menu: profile card, My Profile & Branch, Log out.
 */
/** No BA profile API yet: the menu knows only the signed-in BA id. */
export default function BaeUserMenu({ bdId, greeting }: { bdId: string; greeting: string }) {
  const name = `BA ${bdId}`;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState<'profile' | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e: Event) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const openModal = (m: 'profile') => { setOpen(false); setModal(m); };
  const closeModal = useCallback(() => setModal(null), []);

  const logout = () => {
    // No vendor logout endpoint: signing out drops the token on this device.
    clearSession();
    navigate(paths.signIn, { replace: true });
  };

  return (
    <div className="bum-wrap" ref={wrapRef}>
      <button
        type="button"
        className="bum-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="bae-avatar">{initials(name)}</span>
        <span className="bum-text">
          <span className="bae-greet">{greeting}</span>
          <span className="bae-name">
            {name} <Chevron className={`bum-chev ${open ? 'open' : ''}`} />
          </span>
        </span>
      </button>

      {open && (
        <div className="bum-menu" role="menu">
          <div className="bum-profile">
            <span className="bae-avatar bum-avatar">{initials(name)}</span>
            <div>
              <strong>{name}</strong>
              <span className="bum-role">Business Associate</span>
              <span className="bum-id"><i /> BA ID: {bdId}</span>
            </div>
          </div>

          <div className="bum-sep" />

          <button type="button" role="menuitem" className="bum-item" onClick={() => openModal('profile')}>
            <PersonIcon /> <span>My Profile &amp; Branch</span>
            <em className="bum-zone"><Soon>Soon</Soon></em>
          </button>

          <div className="bum-sep" />

          <button type="button" role="menuitem" className="bum-item bum-logout" onClick={logout}>
            <LogoutIcon /> <span>Log out</span>
            <em>BA {bdId}</em>
          </button>
        </div>
      )}

      <InfoModal open={modal === 'profile'} title="My Profile & Branch" onClose={closeModal}>
        <dl className="im-fields">
          <div><dt>Role</dt><dd>Business Associate</dd></div>
          <div><dt>BA ID</dt><dd>{bdId}</dd></div>
          <div><dt>Name, branch, zone, contact</dt><dd><Soon /></dd></div>
        </dl>
      </InfoModal>

    </div>
  );
}
