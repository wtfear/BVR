// Festival highlight on the customer menu (BD-158; A-30 BD-08.16; owner 2026-12-19/21: Christmas, New Year, Sankranti
// and any festival the Admin adds). Loaded as its own chunk after the menu, so the `/` budget (BD-19/BD-90) is not
// touched. Look only: no price, discount or offer is invented here (BD-103). A-30 gives dish ids only; names, photos and
// prices come from the menu the page already has, and a dish no longer on it simply drops out. Any failure hides the card.
import { useEffect, useState } from 'react';
import { apiClient } from '../../api/client';
import type { FestivalResponse, MenuItem, MenuResponse, PublicFestival } from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { useI18n } from '../../i18n/I18nProvider';
import { formatInr, imageSized } from './format';

/** Ready colour sets (no free colour: AA is checked per set in festivalCard.test.tsx). */
export const FESTIVAL_THEME_COLORS: Record<PublicFestival['theme'], { bg: string; fg: string; badgeBg: string; badgeFg: string }> = {
  CHRISTMAS_RED: { bg: '#8B1A1A', fg: '#FFFFFF', badgeBg: '#F3D27A', badgeFg: '#3B0A0A' },
  NEW_YEAR_NIGHT: { bg: '#14213D', fg: '#FFFFFF', badgeBg: '#FCA311', badgeFg: '#14213D' },
  SANKRANTI_SUN: { bg: '#FFF1CC', fg: '#4A2600', badgeBg: '#9A3412', badgeFg: '#FFFFFF' },
  LEAF_GREEN: { bg: '#1F4D2B', fg: '#FFFFFF', badgeBg: '#D9F99D', badgeFg: '#1F4D2B' },
  ROYAL_MAROON: { bg: '#4A0E2E', fg: '#FFFFFF', badgeBg: '#F5C16C', badgeFg: '#4A0E2E' },
};
const BADGE = {
  FESTIVAL_SPECIAL: ['Festival special', 'పండుగ ప్రత్యేకం'],
  NEW: ['New', 'కొత్తది'],
  LIMITED: ['Limited', 'పరిమితం'],
} as const;
const DAY = 86_400_000;
const HOUR = 3_600_000;

/** `onPick` gets `{ item }`, the shape of the menu page's portion sheet state, so the page passes its setter as it is. */
export default function FestivalCard({ menu, onPick, now = Date.now }: { menu: MenuResponse; onPick?: (pick: { item: MenuItem }) => void; now?: () => number }) {
  const { locale } = useI18n();
  const [festival, setFestival] = useState<PublicFestival | null>(null);

  useEffect(() => {
    let alive = true;
    // Started inside a promise, so even a request that throws at once only hides the card.
    Promise.resolve()
      .then(() => apiClient.get<FestivalResponse>('/menu/festival', { staffAuth: false }))
      .then((r) => { if (alive) setFestival(r.festival); })
      .catch(() => { if (alive) setFestival(null); });
    return () => { alive = false; };
  }, []);

  if (!festival) return null;
  const left = Date.parse(festival.ends_at) - now();
  if (!(left > 0)) return null; // the phone's clock says it is over: never show a finished festival
  const te = locale === 'te';
  const pick = (en: string, tel: string) => (te && tel ? tel : en);
  const c = FESTIVAL_THEME_COLORS[festival.theme];
  const byId = new Map(menu.categories.flatMap((cat) => cat.items).map((i) => [i.id, i] as const));
  const dishes = festival.item_ids.map((id) => byId.get(id)).filter((i): i is MenuItem => i !== undefined);
  const [badgeEn, badgeTe] = BADGE[festival.badge];
  const badge = pick(badgeEn, badgeTe);
  const days = Math.floor(left / DAY);
  const hours = Math.floor((left % DAY) / HOUR);
  const countdown = left <= 3 * DAY
    ? (te ? `ముగియడానికి ${days} రోజులు ${hours} గం.` : `Ends in ${days > 0 ? `${days} day${days === 1 ? '' : 's'} ` : ''}${hours} h`)
    : null;
  const title = pick(festival.title, festival.title_te);
  const text = pick(festival.text, festival.text_te);

  return (
    <section aria-labelledby="festival-title" className="mt-3 rounded-[10px] p-4 space-y-3 shadow-[var(--shadow-warm)]" style={{ background: c.bg, color: c.fg }}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="festival-title" className="telugu-leading m-0 font-brand text-lg font-bold">{title}</h2>
        {countdown ? <p className="m-0 text-xs font-bold tabular-nums">{countdown}</p> : null}
      </div>
      {text ? <p className="telugu-leading m-0 text-sm">{text}</p> : null}
      {dishes.length > 0 ? (
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0">
          {dishes.map((d) => {
            const name = te && d.name_te ? d.name_te : d.name;
            const from = Math.min(...d.variants.map((v) => v.price_paise));
            return (
              <li key={d.id} className="overflow-hidden rounded-lg bg-crisp-white text-dark-espresso">
                {d.image_url ? <img src={imageSized(d.image_url, 176, 96)} alt="" loading="lazy" decoding="async" className="h-24 w-full object-cover" /> : null}
                <div className="space-y-1 p-2">
                  <span className="inline-block rounded-full px-2 py-0.5 text-[11px] font-bold" style={{ background: c.badgeBg, color: c.badgeFg }}>{badge}</span>
                  <p className="telugu-leading m-0 flex items-start gap-1.5 text-sm font-bold">
                    <FssaiIcon dietType={d.diet_type} size={14} showEggLabel />
                    <span>{name}</span>
                  </p>
                  <p className="m-0 text-xs text-muted-ink tabular-nums">{d.variants.length > 1 ? (te ? 'నుండి ' : 'from ') : ''}{formatInr(from)}</p>
                  {onPick ? (
                    <button
                      type="button"
                      aria-label={`${te ? 'జోడించండి' : 'Add'} ${name}`}
                      onClick={() => onPick({ item: d })}
                      className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-burnt-brown px-3 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover"
                    >
                      {te ? 'జోడించండి' : 'Add'}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
