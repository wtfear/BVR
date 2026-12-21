// BD-160 (owner 2026-12-21): a dish price cut on the menu. Both prices are shown, with "pay online", so a cash
// customer is never surprised: the cut is taken only when paying online (#7 works it out again on the server).
import type { MenuItem, MenuVariant } from '../../api/types';
import { formatInr } from './format';

/** The last IST day the offer runs ("31 Dec"); ends_at is exclusive, so a midnight end belongs to the day before. */
export function offerLastDay(endsAt: string): string {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(Date.parse(endsAt) - 1));
}

/** The plate price: struck menu price and the online price when the plate has a live cut. */
export function PlatePrice({ variant }: { variant: MenuVariant }) {
  if (!variant.offer) return <>{formatInr(variant.price_paise)}</>;
  return (
    <>
      <s className="font-medium text-muted-ink">{formatInr(variant.price_paise)}</s>{' '}
      <span className="text-veg-green">{formatInr(variant.offer.price_after_paise)}</span>
    </>
  );
}

/** One line under the dish: the biggest saving on any of its plates, and the last day. Nothing when no plate has one. */
export function OfferNote({ item, locale }: { item: MenuItem; locale: 'en' | 'te' }) {
  let best: { save: number; endsAt: string } | null = null;
  for (const v of item.variants) {
    if (!v.offer) continue;
    const save = v.price_paise - v.offer.price_after_paise;
    if (save > 0 && (best === null || save > best.save)) best = { save, endsAt: v.offer.ends_at };
  }
  if (best === null) return null;
  const day = offerLastDay(best.endsAt);
  return (
    <p className="m-0 flex flex-wrap items-center gap-1.5 text-xs font-bold text-veg-green tabular-nums">
      <span className="rounded-full bg-veg-green px-2 py-0.5 text-[11px] text-crisp-white">{locale === 'te' ? 'ఆన్‌లైన్ చెల్లింపు' : 'Pay online'}</span>
      <span>{locale === 'te' ? `ఆన్‌లైన్‌లో చెల్లిస్తే ${formatInr(best.save)} తగ్గింపు · ${day} వరకు` : `${formatInr(best.save)} off when you pay online · till ${day}`}</span>
    </p>
  );
}
