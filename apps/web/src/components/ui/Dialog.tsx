import { useEffect, useRef, type ReactNode } from 'react';

const TABBABLE =
  'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
// Dialogs stack (a cancel dialog over the order drawer): only the top one answers the keyboard.
const openDialogs: HTMLElement[] = [];

/**
 * The panel of a Counter or Admin dialog, with the keyboard contract of NFR §4: it has a name, takes focus when it
 * opens, keeps Tab inside, closes on Esc and gives focus back. The caller draws the backdrop. Mounted = open.
 */
export function DialogPanel({
  label,
  onClose,
  className,
  children,
}: {
  label: string;
  onClose: () => void;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const before = document.activeElement;
    openDialogs.push(panel);
    if (!panel.contains(before)) panel.focus(); // a field with autoFocus keeps it

    const onKeyDown = (e: KeyboardEvent) => {
      if (openDialogs.at(-1) !== panel) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const stops = [...panel.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.getClientRects().length > 0);
      const first = stops[0];
      const last = stops.at(-1);
      const at = document.activeElement;
      if (!first || !last) {
        e.preventDefault();
        panel.focus();
      } else if (!panel.contains(at) || (e.shiftKey ? at === first || at === panel : at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      openDialogs.splice(openDialogs.indexOf(panel), 1);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  return (
    <section ref={ref} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} className={className}>
      {children}
    </section>
  );
}
