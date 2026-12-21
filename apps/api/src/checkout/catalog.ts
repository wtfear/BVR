// Read side of Group A (Slice 2.6a, BD-67): store availability inputs, the public menu, zones, cart pricing and the
// zone check. Everything is read from the database on each call (no LRU yet: invalidation arrives with the Admin
// write routes in 2.14). Prices, fees and radii always come from rows, never from a request body.
import { sql, type DB, type Kysely } from '@bvr/db';
import { POPULAR_DISHES_MAX, RadiusZoneGeojsonSchema, type CartLine, type MenuResponse, type OverrideMode, type StoreAvailabilityResponse } from '@bvr/contracts';
import {
  computeEta, computePricing, dishOfferCuts, evaluateStoreAvailability, istClock, liveDishOffers, onlineCuts,
  type Availability, type DateOverride, type PricingBreakdown, type PricingResult, type Shift, type ShiftTimes, type StoreScheduleConfig,
} from '@bvr/fsm';

type Exec = Kysely<DB>;

// ------------------------------------------------------------------------------------------------ store

export interface StoreNow extends Availability { override?: { mode: OverrideMode; expiresAt: Date } }

interface ShiftRow { open_time_ist: string; close_time_ist: string; last_order_cutoff_min: number }
const shift = (r: ShiftRow): ShiftTimes => ({ openTimeIst: r.open_time_ist, closeTimeIst: r.close_time_ist, lastOrderCutoffMin: r.last_order_cutoff_min });

type Calendar = Pick<StoreScheduleConfig, 'weekly' | 'dateOverrides'>;
/** Weekly shifts, and date overrides from the IST day before `nowMs` to a week after it. */
async function calendar(db: Exec, nowMs: number): Promise<Calendar> {
  const weekly = (await sql<ShiftRow & { day_of_week: number; is_active: boolean }>`
    SELECT day_of_week, open_time_ist::text AS open_time_ist, close_time_ist::text AS close_time_ist, last_order_cutoff_min, is_active
      FROM store_schedules`.execute(db)).rows.map((r): Shift => ({ ...shift(r), dayOfWeek: r.day_of_week, isActive: r.is_active }));
  const dateOverrides: Record<string, DateOverride> = {};
  const from = istClock(nowMs).prevDateIst;
  for (const r of (await sql<{ d: string; is_closed: boolean; custom_shifts_json: unknown }>`
    SELECT override_date_ist::text AS d, is_closed, custom_shifts_json FROM store_date_overrides
     WHERE override_date_ist BETWEEN ${from}::date AND ${from}::date + 8`.execute(db)).rows) {
    const shifts = Array.isArray(r.custom_shifts_json) ? (r.custom_shifts_json as ShiftRow[]).map(shift) : null; // BD-42: column shape
    dateOverrides[r.d] = { isClosed: r.is_closed, customShifts: shifts };
  }
  return { weekly, dateOverrides };
}

/** SM8 over the live rows at business time `nowMs` (C1:L489–527). The newest uncleared, unexpired override wins. */
export async function storeNow(db: Exec, nowMs: number): Promise<StoreNow> {
  const cal = await calendar(db, nowMs);
  const o = (await sql<{ mode: OverrideMode; expires_at: Date }>`
    SELECT mode, expires_at FROM store_manual_overrides WHERE cleared_at IS NULL AND expires_at > ${new Date(nowMs)}
     ORDER BY created_at DESC, id DESC LIMIT 1`.execute(db)).rows[0];
  const a = evaluateStoreAvailability(istClock(nowMs), {
    ...cal, ...(o ? { activeManualOverride: { mode: o.mode, expiresAtMs: o.expires_at.getTime() } } : {}),
  });
  return o && (a.state === 'FORCE_OPEN' || a.state === 'FORCE_CLOSED') ? { ...a, override: { mode: o.mode, expiresAt: o.expires_at } } : a;
}

/** #1 and the STORE_STATUS_UPDATED event. */
export const storeView = (s: StoreNow): StoreAvailabilityResponse => ({
  state: s.state, checkout_allowed: s.checkoutAllowed,
  ...(!s.checkoutAllowed && s.nextOpenIst ? { next_open_ist: s.nextOpenIst } : {}),
  ...(s.override ? { active_override: { mode: s.override.mode, expires_at: s.override.expiresAt.toISOString() } } : {}),
});

/** BD-04's clock: long enough to prove 90 minutes closed. */
const CLOSED_LOOKBACK_MIN = 95;
/**
 * When the store last stopped being open (minute precision, at most 95 minutes back), or null while it is open.
 * Walks back one minute at a time through the shifts and the manual overrides as they stood at that minute.
 */
export async function storeClosedSince(db: Exec, nowMs: number): Promise<number | null> {
  const from = nowMs - CLOSED_LOOKBACK_MIN * 60_000;
  const cal = await calendar(db, from);
  const overrides = (await sql<{ mode: OverrideMode; start: number; stop: number }>`
    SELECT mode, (extract(epoch FROM created_at) * 1000)::float8 AS start, (extract(epoch FROM LEAST(expires_at, COALESCE(cleared_at, expires_at))) * 1000)::float8 AS stop
      FROM store_manual_overrides WHERE created_at <= ${new Date(nowMs)} AND expires_at > ${new Date(from)} AND (cleared_at IS NULL OR cleared_at > ${new Date(from)})
     ORDER BY created_at DESC, id DESC`.execute(db)).rows;
  let since: number | null = null;
  for (let t = nowMs; t >= from; t -= 60_000) {
    const o = overrides.find((x) => x.start <= t && x.stop > t);
    const { state } = evaluateStoreAvailability(istClock(Math.trunc(t)), { ...cal, ...(o ? { activeManualOverride: { mode: o.mode, expiresAtMs: o.stop } } : {}) });
    if (state === 'OPEN' || state === 'FORCE_OPEN' || state === 'CLOSING_SOON') break;
    since = t;
  }
  return since;
}

// ------------------------------------------------------------------------------------------------ settings

export interface TaxConfig { gstMode: 'INCLUSIVE' | 'EXCLUSIVE'; gstRateBps: number }
export interface Limits { maxOrderValuePaise: number; maxCodOrderValuePaise: number }
export interface CodLimits { maxCodOrderValuePaise: number; maxOpenCodOrders: number }
export interface ZoneFees { deliveryFeePaise: number; minOrderValuePaise: number; freeDeliveryAbovePaise: number | null }

async function setting(db: Exec, key: string): Promise<Record<string, unknown>> {
  const r = (await sql<{ v: Record<string, unknown> }>`SELECT value_json AS v FROM store_settings WHERE key = ${key}`.execute(db)).rows[0];
  if (!r) throw new Error(`store_settings['${key}'] is missing (seeded by 0005)`);
  return r.v;
}
const int = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error(`store_settings: ${name} is not a non-negative integer`);
  return v;
};

/**
 * BD-140 (owner 2026-12-19, amends BD-68): the Admin chooses GST inside the menu price (INCLUSIVE) or added on top
 * (EXCLUSIVE). The checkout freezes the mode with its amounts (checkout_sessions.gst_mode, 0010), so an order keeps
 * the mode it was priced with. GST_MODE is only the fallback for a session priced before 0010.
 */
export const GST_MODE = 'INCLUSIVE' as const;
export async function taxConfig(db: Exec): Promise<TaxConfig> {
  const t = await setting(db, 'tax_config');
  const mode = t['gst_mode'] ?? GST_MODE;
  if (mode !== 'INCLUSIVE' && mode !== 'EXCLUSIVE') throw new Error('store_settings: tax_config.gst_mode must be INCLUSIVE or EXCLUSIVE');
  return { gstMode: mode, gstRateBps: int(t['gst_rate_bps'], 'tax_config.gst_rate_bps') };
}

export async function pricingDefaults(db: Exec): Promise<{ limits: Limits; zone: ZoneFees }> {
  const p = await setting(db, 'pricing_defaults');
  const free = p['default_free_delivery_above_paise'];
  return {
    limits: { maxOrderValuePaise: int(p['max_order_value_paise'], 'max_order_value_paise'), maxCodOrderValuePaise: int(p['max_cod_order_value_paise'], 'max_cod_order_value_paise') },
    zone: {
      deliveryFeePaise: int(p['default_delivery_fee_paise'], 'default_delivery_fee_paise'),
      minOrderValuePaise: int(p['default_min_order_value_paise'], 'default_min_order_value_paise'),
      freeDeliveryAbovePaise: free === null || free === undefined ? null : int(free, 'default_free_delivery_above_paise'),
    },
  };
}

/** PRD §2.1 pricing_defaults: the COD value cap and open-COD-order cap (C1:L179, codCaps). */
export async function codLimits(db: Exec): Promise<CodLimits> {
  const p = await setting(db, 'pricing_defaults');
  return { maxCodOrderValuePaise: int(p['max_cod_order_value_paise'], 'max_cod_order_value_paise'), maxOpenCodOrders: int(p['max_open_cod_orders_per_customer'], 'max_open_cod_orders_per_customer') };
}

// ------------------------------------------------------------------------------------------------ menu

/**
 * The global menu version (BD-67): SUM(menu_items.menu_version). Every price-affecting write bumps one item's
 * version by one and rows are never deleted (PRD §3.3 soft delete), so the sum strictly increases on every change.
 */
export async function currentMenuVersion(db: Exec): Promise<number> {
  const v = Number((await sql<{ v: string | null }>`SELECT sum(menu_version)::text AS v FROM menu_items`.execute(db)).rows[0]?.v ?? 0);
  return Math.max(1, v);
}

const ACTIVE_KOT = ['KOT_SENT', 'KOT_ACCEPTED', 'KOT_PREPARING'];
export async function activeKotCount(db: Exec): Promise<number> {
  return Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM orders WHERE status = ANY(${ACTIVE_KOT}::text[])`.execute(db)).rows[0]?.n ?? 0);
}

/** PRD §3.1: a variant is orderable only if it, its item and its category are available and not archived. */
const ORDERABLE = sql`c.is_available AND c.archived_at IS NULL AND i.is_available AND i.archived_at IS NULL AND v.is_available AND v.archived_at IS NULL`;

/** #2. nowMs (BD-160): a variant with a live dish price cut carries its online price and when the offer ends. */
export async function publicMenu(db: Exec, nowMs: number = Date.now()): Promise<MenuResponse> {
  const rows = (await sql<{
    cat_id: string; cat_name: string; cat_name_te: string | null; item_id: string; name: string; name_te: string | null; description: string | null;
    description_te: string | null; diet_type: 'VEG' | 'NON_VEG' | 'EGG'; image_url: string | null; prep_time_min: number; packaging_fee_paise: number;
    variant_id: string; label: string; label_te: string | null; price_paise: number; is_default: boolean;
  }>`
    SELECT c.id AS cat_id, c.name AS cat_name, c.name_te AS cat_name_te, i.id AS item_id, i.name, i.name_te, i.description, i.description_te,
           i.diet_type, i.image_url, i.prep_time_min, i.packaging_fee_paise, v.id AS variant_id, v.label, v.label_te, v.price_paise, v.is_default
      FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id JOIN menu_categories c ON c.id = i.category_id
     WHERE ${ORDERABLE}
     ORDER BY c.sort_order, c.name, c.id, i.sort_order, i.name, i.id, v.sort_order, v.price_paise, v.id`.execute(db)).rows;
  const offers = await liveDishOffers(db, nowMs);
  const categories: MenuResponse['categories'] = [];
  for (const r of rows) {
    let c = categories[categories.length - 1];
    if (c?.id !== r.cat_id) categories.push(c = { id: r.cat_id, name: r.cat_name, name_te: r.cat_name_te, items: [] });
    let i = c.items[c.items.length - 1];
    if (i?.id !== r.item_id) {
      c.items.push(i = {
        id: r.item_id, name: r.name, name_te: r.name_te, description: r.description, description_te: r.description_te, diet_type: r.diet_type,
        image_url: r.image_url, prep_time_min: r.prep_time_min, packaging_fee_paise: r.packaging_fee_paise, variants: [],
      });
    }
    // BD-160 c: one plate's cut (the biggest offer that fits); "at most N plates" is a cart rule, not a menu one
    const cut = offers.length === 0 ? null : dishOfferCuts([{ itemId: r.item_id, variantId: r.variant_id, unitPricePaise: r.price_paise, qty: 1 }], offers).lines[0]!;
    const o = cut?.offerId ? offers.find((x) => x.id === cut.offerId) : undefined;
    i.variants.push({
      id: r.variant_id, label: r.label, label_te: r.label_te, price_paise: r.price_paise, is_default: r.is_default,
      ...(o && cut ? { offer: { price_after_paise: r.price_paise - cut.cutPaise, ends_at: o.endsAt.toISOString() } } : {}),
    });
  }
  const [zones, kots] = await Promise.all([activeZones(db), activeKotCount(db)]);
  const etaBase = computeEta({ prepTimesMin: [], activeKotCount: kots, zoneTravelMin: zones[0]?.est_delivery_min ?? null }).etaMin;
  return { menu_version: await currentMenuVersion(db), eta_base_min: etaBase, categories };
}

const UUID_TEXT = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

/**
 * A-27 (BD-08.13): orderable dishes ranked by quantity ordered in the last 30 days, then by menu position (#2's
 * order), so a short history is topped up and the list is never empty while anything can be ordered. A rejected or
 * counter-cancelled order is not demand. Snapshot lines are read defensively: a line that is not an object, has no
 * uuid item_id or a non-number qty is skipped (the CASE keeps the uuid cast off any row the regex refused).
 */
export async function popularItemIds(db: Exec): Promise<string[]> {
  return (await sql<{ id: string }>`
    WITH demand AS (
      SELECT CASE WHEN e->>'item_id' ~ ${UUID_TEXT} THEN (e->>'item_id')::uuid END AS item_id, sum((e->>'qty')::numeric) AS qty
        FROM orders o
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.items_snapshot_json) = 'array' THEN o.items_snapshot_json ELSE '[]'::jsonb END) e
       WHERE o.created_at >= now() - interval '30 days' AND o.status NOT IN ('COUNTER_REJECTED', 'CANCELLED_BY_COUNTER')
         AND jsonb_typeof(e) = 'object' AND jsonb_typeof(e->'qty') = 'number' AND e->>'item_id' ~ ${UUID_TEXT}
       GROUP BY 1),
    orderable AS (
      SELECT i.id, row_number() OVER (ORDER BY c.sort_order, c.name, c.id, i.sort_order, i.name, i.id) AS menu_pos
        FROM menu_items i JOIN menu_categories c ON c.id = i.category_id
       WHERE c.is_available AND c.archived_at IS NULL AND i.is_available AND i.archived_at IS NULL
         AND EXISTS (SELECT 1 FROM menu_item_variants v WHERE v.menu_item_id = i.id AND v.is_available AND v.archived_at IS NULL))
    SELECT o.id FROM orderable o LEFT JOIN demand d ON d.item_id = o.id
     ORDER BY COALESCE(d.qty, 0) DESC, o.menu_pos
     LIMIT ${POPULAR_DISHES_MAX}`.execute(db)).rows.map((r) => r.id);
}

// ------------------------------------------------------------------------------------------------ cart

export interface PricedLine extends CartLine { packaging_fee_paise: number; prep_time_min: number }
export type CartLookup =
  | { ok: true; lines: PricedLine[] }
  | { ok: false; code: 'VALIDATION_ERROR'; unknown: string[] }
  | { ok: false; code: 'ITEM_OUT_OF_STOCK'; unavailable: string[] };

/** Prices each requested variant from its row (PRD §3.2 line object); unknown ids and unorderable rows are refused. */
export async function lookupCart(db: Exec, items: ReadonlyArray<{ variant_id: string; qty: number; note?: string | null }>): Promise<CartLookup> {
  const ids = items.map((x) => x.variant_id.toLowerCase());
  const rows = (await sql<{
    variant_id: string; item_id: string; name: string; name_te: string | null; label: string; label_te: string | null; diet_type: 'VEG' | 'NON_VEG' | 'EGG';
    price_paise: number; packaging_fee_paise: number; prep_time_min: number; orderable: boolean;
  }>`
    SELECT v.id::text AS variant_id, i.id::text AS item_id, i.name, i.name_te, v.label, v.label_te, i.diet_type, v.price_paise,
           i.packaging_fee_paise, i.prep_time_min, (${ORDERABLE}) AS orderable
      FROM menu_item_variants v JOIN menu_items i ON i.id = v.menu_item_id JOIN menu_categories c ON c.id = i.category_id
     WHERE v.id = ANY(${ids}::uuid[])`.execute(db)).rows;
  const by = new Map(rows.map((r) => [r.variant_id, r]));
  const unknown = ids.filter((id) => !by.has(id));
  if (unknown.length) return { ok: false, code: 'VALIDATION_ERROR', unknown };
  const unavailable = ids.filter((id) => !by.get(id)!.orderable);
  if (unavailable.length) return { ok: false, code: 'ITEM_OUT_OF_STOCK', unavailable };
  return {
    ok: true,
    lines: items.map((x) => {
      const r = by.get(x.variant_id.toLowerCase())!;
      return {
        item_id: r.item_id, variant_id: r.variant_id, name: r.name, name_te: r.name_te, variant_label: r.label, variant_label_te: r.label_te,
        diet_type: r.diet_type, qty: x.qty, unit_price_paise: r.price_paise, line_total_paise: r.price_paise * x.qty,
        packaging_fee_paise: r.packaging_fee_paise, prep_time_min: r.prep_time_min, ...(x.note ? { note: x.note } : {}), // BD-143
      };
    }),
  };
}

/** The stored snapshot lines → the public line objects (drops the internal pricing helpers). */
export const publicLine = (l: PricedLine): CartLine => ({
  item_id: l.item_id, variant_id: l.variant_id, name: l.name, name_te: l.name_te, variant_label: l.variant_label, variant_label_te: l.variant_label_te,
  diet_type: l.diet_type, qty: l.qty, unit_price_paise: l.unit_price_paise, line_total_paise: l.line_total_paise,
  ...(typeof l.note === 'string' && l.note !== '' ? { note: l.note } : {}),
});

export type LinesPriced = Extract<PricingResult, { ok: true }> | (Extract<PricingResult, { ok: false }> & { details: Record<string, number> });
/**
 * discountPaise (BD-159): a coupon amount already checked by checkCoupon; offerDiscountPaise (BD-160): the dish cuts
 * from onlineCuts. The food minimum is judged before both.
 */
export async function priceLines(db: Exec, lines: readonly PricedLine[], zone: ZoneFees | null, discountPaise = 0, offerDiscountPaise = 0): Promise<LinesPriced> {
  const [tax, d] = await Promise.all([taxConfig(db), pricingDefaults(db)]);
  const fees = zone ?? d.zone;
  const p = computePricing({
    lines: lines.map((l) => ({ unitPricePaise: l.unit_price_paise, qty: l.qty, packagingFeePaise: l.packaging_fee_paise })),
    zone: fees, limits: d.limits, tax, discountPaise, offerDiscountPaise,
  });
  if (p.ok) return p;
  // The catalog sentences carry the day-0 amounts, so the amounts in force go along (API §3.1 details.shortfall_paise, BD-133).
  if (p.code === 'ORDER_VALUE_EXCEEDS_MAX') return { ...p, details: { maximum_paise: d.limits.maxOrderValuePaise } };
  const subtotal = lines.reduce((sum, l) => sum + l.unit_price_paise * l.qty, 0);
  return { ...p, details: { minimum_paise: fees.minOrderValuePaise, shortfall_paise: fees.minOrderValuePaise - subtotal } };
}

/**
 * BD-160 g: the price when paying online with the dish offers live now, or undefined when no offer applies (the cash
 * price is the only price). Shown before payment; SELECT_PREPAID works the cuts out again and freezes them.
 */
export async function onlinePricing(db: Exec, lines: readonly PricedLine[], zone: ZoneFees | null, nowMs: number): Promise<PricingBreakdown | undefined> {
  const cuts = await onlineCuts(db, lines, nowMs);
  if (cuts.totalPaise === 0) return undefined;
  const p = await priceLines(db, lines, zone, 0, cuts.totalPaise);
  return p.ok ? p.breakdown : undefined;
}

// ------------------------------------------------------------------------------------------------ zones

export interface ZoneRow {
  id: string; name: string; zone_type: string; geojson: unknown; delivery_fee_paise: number; min_order_value_paise: number;
  free_delivery_above_paise: number | null; est_delivery_min: number; allow_manual_verify: boolean;
}

export async function activeZones(db: Exec): Promise<ZoneRow[]> {
  return (await sql<ZoneRow>`
    SELECT id::text AS id, name, zone_type, geojson, delivery_fee_paise, min_order_value_paise, free_delivery_above_paise, est_delivery_min, allow_manual_verify
      FROM delivery_zones WHERE is_active ORDER BY name, id`.execute(db)).rows;
}
export async function zoneById(db: Exec, id: string): Promise<ZoneRow | undefined> {
  return (await activeZones(db)).find((z) => z.id === id);
}
export const zoneFees = (z: ZoneRow): ZoneFees =>
  ({ deliveryFeePaise: z.delivery_fee_paise, minOrderValuePaise: z.min_order_value_paise, freeDeliveryAbovePaise: z.free_delivery_above_paise });
/**
 * The cart before the address is known (BD-133): the area #3 lists first, which is the one the website shows, with the
 * lowest minimum of all areas. The address step checks the real area, so the cart never refuses what an area would take.
 */
export const cartFees = (zones: readonly ZoneRow[]): ZoneFees | null =>
  zones[0] ? { ...zoneFees(zones[0]), minOrderValuePaise: Math.min(...zones.map((z) => z.min_order_value_paise)) } : null;

const EARTH_MEAN_RADIUS_METRES = 6_371_008.8; // IUGG mean radius
const rad = (d: number) => (d * Math.PI) / 180;
/** Great-circle distance in metres (haversine). */
export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_MEAN_RADIUS_METRES * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface ZoneCheck { zone: ZoneRow | null; insideZone: boolean; manualVerifyAllowed: boolean }

/**
 * BD-51(b) + BD-67. With a GPS pin: the nearest active RADIUS zone whose row passes RadiusZoneGeojsonSchema and
 * whose radius_m covers the pin; a pin known to be outside is never rescued by manual verification. Without a
 * pin (PRD §4.1 GPS optional; the locality picker needs LOCALITY_LIST zones, which BD-53 defers): only a zone
 * with allow_manual_verify = true accepts it (C1:L174–L175), the first in (name, id) order.
 */
export function checkZone(zones: readonly ZoneRow[], pin: { lat: number; lng: number } | null): ZoneCheck {
  if (pin === null) {
    const z = zones.find((x) => x.allow_manual_verify) ?? null;
    return { zone: z, insideZone: false, manualVerifyAllowed: z !== null };
  }
  let best: { z: ZoneRow; d: number } | null = null;
  for (const z of zones) {
    if (z.zone_type !== 'RADIUS') continue;
    const g = RadiusZoneGeojsonSchema.safeParse(z.geojson);
    if (!g.success) continue;
    const [lng, lat] = g.data.geometry.coordinates;
    const d = haversineM({ lat, lng }, pin);
    if (d <= g.data.properties.radius_m && (best === null || d < best.d)) best = { z, d };
  }
  return { zone: best?.z ?? null, insideZone: best !== null, manualVerifyAllowed: false };
}
