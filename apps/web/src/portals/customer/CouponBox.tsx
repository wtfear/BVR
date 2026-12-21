// BD-159: "Have a coupon?" on the checkout payment step. A-31 answers the discounted online price; nothing is held
// until the customer pays online (#7 carries the code and the server checks it again). Coupons are online only.
import { useState } from 'react';
import { ApiClientError, apiClient } from '../../api/client';
import type { CouponCheckResponse } from '../../api/types';
import { useI18n } from '../../i18n/I18nProvider';
import { formatApiError, formatInr } from './format';

const CODE = /^[A-Z0-9]{4,16}$/;

const COPY = {
  en: {
    label: 'Coupon code', placeholder: 'Have a coupon?', apply: 'Apply', checking: 'Checking…', remove: 'Remove',
    save: (r: string) => `You save ${r}`, onlineOnly: 'Coupons work with online payment only.',
    reasons: {
      NOT_FOUND: 'This code is not valid.', NOT_STARTED: 'This offer has not started yet.', ENDED: 'This offer has ended.',
      USED_UP: 'This offer is fully used.', ALREADY_USED: 'You have already used this code.', FIRST_ORDER_ONLY: 'This code is for your first order only.',
      ONLINE_ONLY: 'Coupons work with online payment only.', NOTHING_TO_DISCOUNT: 'This code gives no saving on this order.',
      DETAILS_FIRST: 'Fill in your details first.', NOT_FOR_THESE_DISHES: 'This code is not for the dishes in your cart.',
    } as Record<string, string>,
    below: (more: string, min: string) => `Add ${more} more food to use this code (minimum ${min}).`,
    forDishes: (names: string) => `This code is for ${names}. Add it to use the code.`, or: ' or ',
  },
  te: {
    label: 'కూపన్ కోడ్', placeholder: 'కూపన్ ఉందా?', apply: 'వర్తింపజేయండి', checking: 'చూస్తున్నాం…', remove: 'తీసివేయండి',
    save: (r: string) => `మీకు ${r} ఆదా`, onlineOnly: 'కూపన్‌లు ఆన్‌లైన్ చెల్లింపుకు మాత్రమే.',
    reasons: {
      NOT_FOUND: 'ఈ కోడ్ చెల్లదు.', NOT_STARTED: 'ఈ ఆఫర్ ఇంకా మొదలవలేదు.', ENDED: 'ఈ ఆఫర్ ముగిసింది.',
      USED_UP: 'ఈ ఆఫర్ పూర్తిగా వాడేశారు.', ALREADY_USED: 'మీరు ఈ కోడ్‌ను ఇప్పటికే వాడారు.', FIRST_ORDER_ONLY: 'ఈ కోడ్ మీ మొదటి ఆర్డర్‌కు మాత్రమే.',
      ONLINE_ONLY: 'కూపన్‌లు ఆన్‌లైన్ చెల్లింపుకు మాత్రమే.', NOTHING_TO_DISCOUNT: 'ఈ ఆర్డర్‌పై ఈ కోడ్‌తో ఆదా లేదు.',
      DETAILS_FIRST: 'ముందు మీ వివరాలు నింపండి.', NOT_FOR_THESE_DISHES: 'ఈ కోడ్ మీ కార్ట్‌లోని వంటకాలకు కాదు.',
    } as Record<string, string>,
    below: (more: string, min: string) => `ఈ కోడ్ కోసం ఇంకా ${more} ఆహారం జోడించండి (కనీసం ${min}).`,
    forDishes: (names: string) => `ఈ కోడ్ ${names} కోసం. కోడ్ వాడటానికి దాన్ని జోడించండి.`, or: ' లేదా ',
  },
};

/** The words for a refused code (COUPON_NOT_VALID details.reason); also used when #7 refuses one. */
export function couponRefusalText(err: unknown, locale: 'en' | 'te'): string {
  const c = COPY[locale];
  if (err instanceof ApiClientError && err.code === 'COUPON_NOT_VALID') {
    const d = err.details ?? {};
    if (d.reason === 'BELOW_MINIMUM' && typeof d.shortfall_paise === 'number' && typeof d.minimum_paise === 'number') {
      return c.below(formatInr(d.shortfall_paise), formatInr(d.minimum_paise));
    }
    // BD-160: name the dishes the code is for (Telugu name when there is one)
    if (d.reason === 'NOT_FOR_THESE_DISHES' && Array.isArray(d.dishes) && d.dishes.length > 0) {
      const names = (d.dishes as unknown[]).flatMap((x) => {
        if (typeof x !== 'object' || x === null) return [];
        const o = x as Record<string, unknown>;
        const name = (locale === 'te' && typeof o.name_te === 'string' && o.name_te) || (typeof o.name === 'string' ? o.name : '');
        const portion = (locale === 'te' && typeof o.portion_te === 'string' && o.portion_te) || (typeof o.portion === 'string' ? o.portion : '');
        return name ? [portion ? `${name} (${portion})` : name] : [];
      });
      if (names.length > 0) return c.forDishes(names.join(c.or));
    }
    return c.reasons[String(d.reason)] ?? c.reasons.NOT_FOUND!;
  }
  if (err instanceof ApiClientError && err.code === 'VALIDATION_ERROR') return c.reasons.NOT_FOUND!;
  return formatApiError(err, locale).message;
}

export default function CouponBox({ sid, applied, onApplied }: {
  sid: string; applied: CouponCheckResponse | null; onApplied: (r: CouponCheckResponse | null) => void;
}) {
  const { locale } = useI18n();
  const c = COPY[locale];
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const apply = async () => {
    const clean = code.trim().toUpperCase();
    setRefusal(null);
    if (!CODE.test(clean)) { setRefusal(c.reasons.NOT_FOUND!); return; }
    setBusy(true);
    try {
      onApplied(await apiClient.post<CouponCheckResponse>(`/checkout/sessions/${encodeURIComponent(sid)}/coupon`, { code: clean }, { staffAuth: false }));
    } catch (err) {
      setRefusal(couponRefusalText(err, locale));
    } finally {
      setBusy(false);
    }
  };

  if (applied) {
    return (
      <div className="rounded-lg border border-veg-green/50 bg-soft-cream px-3 py-2.5 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="font-bold text-dark-espresso">{applied.code}</span>
          <button type="button" onClick={() => { setCode(''); onApplied(null); }} className="min-h-11 px-2 text-xs font-bold text-rust-brown underline">
            {c.remove}
          </button>
        </div>
        <p className="m-0 font-bold text-veg-green tabular-nums">{c.save(formatInr(applied.discount_paise))}</p>
        <p className="m-0 text-[11px] text-muted-ink">{c.onlineOnly}</p>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <input
          aria-label={c.label}
          value={code}
          maxLength={20}
          autoCapitalize="characters"
          autoComplete="off"
          placeholder={c.placeholder}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void apply(); } }}
          className="h-11 min-w-0 flex-1 rounded border border-antique-gold/50 bg-crisp-white px-3 text-sm uppercase text-dark-espresso placeholder:normal-case placeholder:text-muted-ink focus:border-burnt-brown focus:outline-none focus:ring-2 focus:ring-burnt-brown"
        />
        <button type="button" disabled={busy || code.trim() === ''} onClick={() => void apply()}
          className="min-h-11 rounded border border-burnt-brown px-3 text-sm font-bold text-burnt-brown disabled:opacity-50">
          {busy ? c.checking : c.apply}
        </button>
      </div>
      {refusal ? <p role="alert" className="m-0 text-xs font-bold text-non-veg-red">{refusal}</p> : null}
    </div>
  );
}
