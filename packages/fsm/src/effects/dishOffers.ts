// BD-160 (owner 2026-12-21): dish price cuts. One read for the menu, the checkout preview and the SELECT_PREPAID
// pricing effect, so all three see the same live offers. No use counter, so no lock (BD-160 h).
import { sql, type DB, type Kysely } from '@bvr/db';
import { dishOfferCuts, type LineCut, type OfferRule, type PlateLine } from '../pure/pricing.js';
import { UUID_RE } from './common.js';

interface OfferRow { id: string; menu_item_id: string; variant_id: string | null; kind: 'FLAT' | 'PERCENT'; amount_paise: number | null; percent_bps: number | null; max_plates: number | null; ends_at: Date }
export type LiveOffer = OfferRule & { endsAt: Date };

/** The switched-on offers live at nowMs, for these dishes (all dishes when itemIds is undefined). */
export async function liveDishOffers(x: Kysely<DB>, nowMs: number, itemIds?: readonly string[]): Promise<LiveOffer[]> {
  const ids = itemIds?.filter((i) => UUID_RE.test(i)); // a non-uuid id can have no offer (and must not reach the ::uuid cast)
  if (ids !== undefined && ids.length === 0) return [];
  const at = new Date(nowMs);
  const rows = (await sql<OfferRow>`
    SELECT id::text AS id, menu_item_id::text AS menu_item_id, variant_id::text AS variant_id, kind, amount_paise, percent_bps, max_plates, ends_at
      FROM dish_offers
     WHERE enabled AND starts_at <= ${at} AND ends_at > ${at}
       ${ids === undefined ? sql`` : sql`AND menu_item_id = ANY(${ids}::uuid[])`}
     ORDER BY id`.execute(x)).rows;
  return rows.map((r) => ({
    id: r.id, itemId: r.menu_item_id, variantId: r.variant_id, kind: r.kind, amountPaise: r.amount_paise, percentBps: r.percent_bps, maxPlates: r.max_plates, endsAt: r.ends_at,
  }));
}

/** A frozen or priced cart line as the checkout stores it (PRD §3.2 line object). */
export interface CartPlateLine { item_id: string; variant_id: string; unit_price_paise: number; qty: number }

/** The cuts on this cart if paid online now (BD-160 c, g). */
export async function onlineCuts(x: Kysely<DB>, lines: readonly CartPlateLine[], nowMs: number): Promise<{ plateLines: PlateLine[]; lines: LineCut[]; totalPaise: number }> {
  const plateLines = lines.map((l) => ({ itemId: l.item_id, variantId: l.variant_id, unitPricePaise: l.unit_price_paise, qty: l.qty }));
  const offers = await liveDishOffers(x, nowMs, [...new Set(plateLines.map((l) => l.itemId))]);
  // no live offer: no cut, and the lines are left exactly as priced (nothing to check them against)
  if (offers.length === 0) return { plateLines, lines: plateLines.map((l) => ({ offerId: null, cutPaise: 0, plates: [{ unitPricePaise: l.unitPricePaise, qty: l.qty }] })), totalPaise: 0 };
  return { plateLines, ...dishOfferCuts(plateLines, offers) };
}
