// BD-154 (owner, 20 Dec 2026): "give admin to acess and perform the counter action by asking are you sure second time".
// The Counter is never asked twice; an Admin on the Counter screen confirms every action that changes an order,
// cash or the menu before anything is sent. Printing is not asked twice.
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { btn, Modal } from '../../components/staff/ui';

type Ask = (what: string) => Promise<boolean>;
const AdminConfirmContext = createContext<Ask>(() => Promise.resolve(true));

export function AdminConfirmProvider({ isAdmin, children }: { isAdmin: boolean; children: ReactNode }) {
  const [pending, setPending] = useState<{ what: string; answer: (yes: boolean) => void } | null>(null);
  const ask = useCallback<Ask>(
    (what) => (isAdmin ? new Promise<boolean>((answer) => setPending({ what, answer })) : Promise.resolve(true)),
    [isAdmin],
  );
  const close = (yes: boolean) => {
    pending?.answer(yes);
    setPending(null);
  };
  return (
    <AdminConfirmContext.Provider value={ask}>
      {children}
      {pending ? (
        <Modal title="Are you sure?" onClose={() => close(false)}>
          <div className="space-y-3 text-sm">
            <p className="font-bold">{pending.what}</p>
            <p>You are signed in as the Admin, doing a Counter step. Please check before you go on.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => close(false)} className={btn.secondary}>No, go back</button>
              <button type="button" onClick={() => close(true)} className={btn.primary}>Yes, do it</button>
            </div>
          </div>
        </Modal>
      ) : null}
    </AdminConfirmContext.Provider>
  );
}

/** Resolves true at once for the Counter; for an Admin, after "Yes, do it". */
export const useAdminConfirm = (): Ask => useContext(AdminConfirmContext);
