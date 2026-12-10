import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMyProfile } from '@/api/customer';
import { useWalletBalance } from '@/api/wallet';
import { useSession } from '@/auth/AuthContext';
import { address, fullName, phone } from '@/lib/customer';
import { inr } from '@/lib/format';
import InfoModal from './InfoModal';
import { Soon, errorText } from '../ui/States';

/*
 * Profile and Passbook (the Service Fee Account) popups, opened from anywhere
 * with `?sheet=profile` or `?sheet=passbook` in the URL, so the phone's back
 * button closes them. Same data as the web dashboard's Profile and Service
 * Fee Account dialogs.
 */

export type CustomerSheet = 'profile' | 'passbook';

export function useCustomerSheet() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('sheet');
  const sheet: CustomerSheet | null = raw === 'profile' || raw === 'passbook' ? raw : null;
  const open = useCallback(
    (name: CustomerSheet) =>
      setParams((p) => {
        p.set('sheet', name);
        return p;
      }),
    [setParams],
  );
  const close = useCallback(() => {
    setParams((p) => {
      p.delete('sheet');
      return p;
    }, { replace: true });
  }, [setParams]);
  return { sheet, open, close };
}

/** "₹12,345.00", "–" while loading, "Unavailable" when the vendor sends none. */
export function useBalanceText() {
  const session = useSession();
  const wallet = useWalletBalance(session?.userId ?? '');
  const balance = wallet.isPending
    ? '–'
    : wallet.isError || wallet.data.available_amount === null
      ? 'Unavailable'
      : inr(wallet.data.available_amount);
  const locked = wallet.data?.locked_amount ?? null;
  return { balance, locked };
}

export default function CustomerModals() {
  const { sheet, close } = useCustomerSheet();
  const profile = useMyProfile();
  const { balance, locked } = useBalanceText();
  const p = profile.data;

  return (
    <>
      <InfoModal open={sheet === 'profile'} title="Profile" onClose={close}>
        {p ? (
          <dl className="im-fields">
            <div>
              <dt>Name</dt>
              <dd>{fullName(p) || '–'}</dd>
            </div>
            <div>
              <dt>Mobile</dt>
              <dd>{phone(p) || '–'}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>{p.email_address && p.email_address.toUpperCase() !== 'NA' ? p.email_address : 'Not added'}</dd>
            </div>
            <div>
              <dt>Address</dt>
              <dd>{address(p) || 'Not added'}</dd>
            </div>
          </dl>
        ) : (
          <p className="im-note">{profile.isError ? errorText(profile.error) : 'Loading…'}</p>
        )}
        <p className="im-note">To update these details, contact your Business Associate.</p>
      </InfoModal>

      <InfoModal open={sheet === 'passbook'} title="Service Fee Account" onClose={close}>
        <p className="im-balance">
          Current balance <strong>{balance}</strong>
        </p>
        {locked !== null && locked > 0 && (
          <p className="im-balance">
            Locked <strong>{inr(locked)}</strong>
          </p>
        )}
        <p className="im-note">
          Transaction history <Soon />
        </p>
      </InfoModal>
    </>
  );
}
