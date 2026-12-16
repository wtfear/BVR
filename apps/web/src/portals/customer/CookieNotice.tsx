// The cookie question (owner 2026-12-16, BD-133): a pop-up at the bottom with a real choice. An order always needs its
// own cookies; "recommended" also keeps typed delivery details on this phone (commitCheckoutDraft), and nothing else.
// The page learns the pop-up's height, so the View Cart bar and the last button of a page stay above it.
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useI18n } from '../../i18n/I18nProvider';
import { chooseCookies, cookieChoice, type CookieChoice } from './cookieChoice';
import { ctl } from './controls';

export function CookieNotice() {
  const { locale } = useI18n();
  const [open, setOpen] = useState(() => cookieChoice() === null);
  const box = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const el = box.current;
    if (!open || !el) return;
    const measure = () => root.setProperty('--cookie-h', `${el.offsetHeight + 12}px`);
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      root.removeProperty('--cookie-h');
    };
  }, [open, locale]);

  if (!open) return null;
  const te = locale === 'te';
  const choose = (c: CookieChoice) => {
    chooseCookies(c);
    setOpen(false);
  };
  return (
    <section
      ref={box}
      aria-label={te ? 'కుకీలు' : 'Cookies'}
      className="popup-in fixed inset-x-3 bottom-3 z-50 mx-auto max-w-[560px] rounded-[12px] border border-antique-gold bg-crisp-white p-3.5 text-dark-espresso shadow-2xl print:hidden"
    >
      <p className="m-0 text-sm font-bold">{te ? 'కుకీలు' : 'Cookies'}</p>
      <p className="mt-1 mb-0 text-xs leading-relaxed text-muted-ink">
        {te
          ? 'మీ ఆర్డర్‌కు కొన్ని కుకీలు అవసరం. సిఫార్సు చేసినవి మీ డెలివరీ వివరాలను కూడా ఈ ఫోన్‌లో ఉంచుతాయి.'
          : 'Your order needs a few cookies. Recommended ones also keep your delivery details on this phone, so you do not type them again.'}{' '}
        <Link href="/privacy-policy" className="font-bold text-burnt-brown underline">
          {te ? 'వివరాలు' : 'Learn more'}
        </Link>
      </p>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => choose('needed')} className={`${ctl.outline} flex-1 px-2`}>
          {te ? 'అవసరమైనవి మాత్రమే' : 'Only needed'}
        </button>
        <button type="button" onClick={() => choose('all')} className={`${ctl.primary} flex-1 px-2`}>
          {te ? 'అన్నీ అంగీకరిస్తున్నాను' : 'Accept recommended'}
        </button>
      </div>
    </section>
  );
}
