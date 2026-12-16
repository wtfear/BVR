// Popular dishes on the customer's order page (owner 2026-12-15; BD-08.13). It replaces the on-screen GST invoice:
// the printed bill the rider hands over is the customer's invoice. A-27 gives ids only (G2), so the names, photos
// and prices come from #2 /api/menu, and a dish missing from the menu (sold out since) is simply not shown. Any
// failure hides the section: it is a suggestion, never a reason to break the tracking page.
import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { apiClient } from '../../api/client';
import type { MenuItem, MenuResponse, PopularMenuResponse } from '../../api/types';
import { FssaiIcon } from '../../components/ui/FssaiIcon';
import { useI18n } from '../../i18n/I18nProvider';
import { formatInr, imageSized } from './format';

export function PopularDishes() {
  const { locale } = useI18n();
  const [dishes, setDishes] = useState<MenuItem[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [popular, menu] = await Promise.all([
          apiClient.get<PopularMenuResponse>('/menu/popular', { staffAuth: false }),
          apiClient.get<MenuResponse>('/menu', { staffAuth: false }),
        ]);
        const byId = new Map(menu.categories.flatMap((c) => c.items).map((i) => [i.id, i] as const));
        const found = popular.item_ids.map((id) => byId.get(id)).filter((i): i is MenuItem => i !== undefined);
        if (alive) setDishes(found);
      } catch {
        if (alive) setDishes([]);
      }
    })();
    return () => { alive = false; };
  }, []);

  if (dishes.length === 0) return null;
  const te = locale === 'te';
  return (
    <section
      aria-label={te ? 'ప్రసిద్ధ వంటకాలు' : 'Popular dishes'}
      className="rounded-[10px] border border-antique-gold/40 bg-crisp-white p-4 shadow-[var(--shadow-warm)] space-y-3 print:hidden"
    >
      <h2 className="m-0 font-brand text-lg font-bold text-dark-espresso">{te ? 'ప్రసిద్ధ వంటకాలు' : 'Popular dishes'}</h2>
      <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0">
        {dishes.map((d) => {
          const from = Math.min(...d.variants.map((v) => v.price_paise));
          const name = te && d.name_te ? d.name_te : d.name;
          return (
            <li key={d.id} className="overflow-hidden rounded-lg border border-antique-gold/35 bg-warm-ivory">
              {d.image_url ? (
                <img src={imageSized(d.image_url, 176, 96)} alt="" loading="lazy" decoding="async" className="h-24 w-full object-cover" />
              ) : null}
              <div className="p-2">
                <p className="m-0 flex items-start gap-1.5 text-sm font-bold text-dark-espresso">
                  <FssaiIcon dietType={d.diet_type} size={14} showEggLabel />
                  <span>{name}</span>
                </p>
                <p className="m-0 text-xs text-muted-ink tabular-nums">
                  {d.variants.length > 1 ? (te ? 'నుండి ' : 'from ') : ''}
                  {formatInr(from)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      <Link
        href="/"
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-burnt-brown px-4 py-2 text-sm font-bold text-royal-ivory hover:bg-burnt-brown-hover"
      >
        {te ? 'మెనూ చూసి మళ్ళీ ఆర్డర్ చేయండి' : 'Order again from the menu'}
      </Link>
    </section>
  );
}
