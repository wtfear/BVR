// The site uses only the cookies an order needs (session, order tracking), so there is nothing to refuse: the notice
// says so once and OK puts it away (owner 2026-12-16, BD-132). It sits in the page, so it never covers a button.
import { useState } from 'react';
import { Link } from 'wouter';
import { useI18n } from '../../i18n/I18nProvider';

const KEY = 'bvr_cookie_ok';

function seen(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return true; // storage is blocked, so it could never be put away
  }
}

export function CookieNotice() {
  const { locale } = useI18n();
  const [open, setOpen] = useState(() => !seen());
  if (!open) return null;
  const te = locale === 'te';
  return (
    <div className="border-b border-antique-gold/50 bg-soft-cream px-4 py-2">
      <div className="mx-auto flex max-w-[1100px] items-center justify-between gap-3 text-xs text-dark-espresso">
        <p className="m-0">
          {te
            ? 'మీ ఆర్డర్ కోసం అవసరమైన కుకీలను మాత్రమే వాడుతాము.'
            : 'We use only the cookies needed for your order.'}{' '}
          <Link href="/privacy-policy" className="font-bold text-burnt-brown underline">
            {te ? 'వివరాలు' : 'Learn more'}
          </Link>
        </p>
        <button
          type="button"
          onClick={() => {
            try {
              window.localStorage.setItem(KEY, '1');
            } catch {
              // Shown again next time.
            }
            setOpen(false);
          }}
          className="min-h-11 shrink-0 rounded-lg bg-burnt-brown px-5 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover"
        >
          OK
        </button>
      </div>
    </div>
  );
}
