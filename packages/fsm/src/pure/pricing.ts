// Pricing + GST (PRD §2.2, PRD:L66-L95). BD-05: NULL free threshold = always charge the zone fee.
// BD-R28: generic rate formula — INCLUSIVE gst = roundHalfUp(gross·bps, 10000+bps); EXCLUSIVE gst =
// roundHalfUp(gross·bps, 10000) and total rounds half-up to whole rupees. The odd paisa goes to SGST.
import type { GstMode } from '@bvr/contracts/types';
import { assertPaise, roundHalfUp } from './money.js';

export interface CartLine { unitPricePaise: number; qty: number; packagingFeePaise: number }
/** delivery_zones columns (0003): fee and MOV are NOT NULL; free threshold is nullable (BD-05). */
export interface ZonePricing { deliveryFeePaise: number; minOrderValuePaise: number; freeDeliveryAbovePaise: number | null }
export interface PricingLimits { maxOrderValuePaise: number; maxCodOrderValuePaise: number }
/** discountPaise (BD-159): a coupon amount on the food only, already worked out by couponDiscountPaise; 0 or absent = none. */
/** offerDiscountPaise (BD-160): the dish price cuts, already worked out by dishOfferCuts; 0 or absent = none. */
export interface PricingInput { lines: CartLine[]; zone: ZonePricing; limits: PricingLimits; tax: { gstMode: GstMode; gstRateBps: number }; discountPaise?: number | undefined; offerDiscountPaise?: number | undefined }

/** Same field names as contracts PricingBreakdownSchema (API §5). */
export interface PricingBreakdown {
  subtotal_paise: number; discount_paise: number; offer_discount_paise: number; packaging_fee_paise: number; delivery_fee_paise: number; taxable_value_paise: number;
  cgst_paise: number; sgst_paise: number; round_off_paise: number; total_paise: number; gst_mode: GstMode;
}
export type PricingResult =
  | { ok: true; breakdown: PricingBreakdown; codAllowed: boolean; invoiceType: 'TAX_INVOICE' | 'BILL_OF_SUPPLY' }
  | { ok: false; code: 'BELOW_MINIMUM_ORDER_VALUE' | 'ORDER_VALUE_EXCEEDS_MAX' };

const MAX_BPS = 10_000;

export function computePricing(input: PricingInput): PricingResult {
  const { lines, zone, limits, tax } = input;
  if (lines.length === 0) throw new RangeError('cart is empty');
  let subtotal = 0;
  let packaging = 0;
  for (const [i, l] of lines.entries()) {
    assertPaise(`lines[${i}].unitPricePaise`, l.unitPricePaise, 1);
    assertPaise(`lines[${i}].qty`, l.qty, 1);
    assertPaise(`lines[${i}].packagingFeePaise`, l.packagingFeePaise);
    subtotal += l.unitPricePaise * l.qty;
    packaging += l.packagingFeePaise * l.qty;
  }
  assertPaise('subtotal', subtotal, 1);
  assertPaise('packaging', packaging);
  assertPaise('zone.deliveryFeePaise', zone.deliveryFeePaise);
  assertPaise('zone.minOrderValuePaise', zone.minOrderValuePaise);
  if (zone.freeDeliveryAbovePaise !== null) assertPaise('zone.freeDeliveryAbovePaise', zone.freeDeliveryAbovePaise);
  assertPaise('limits.maxOrderValuePaise', limits.maxOrderValuePaise);
  assertPaise('limits.maxCodOrderValuePaise', limits.maxCodOrderValuePaise);
  if (!Number.isSafeInteger(tax.gstRateBps) || tax.gstRateBps < 0 || tax.gstRateBps > MAX_BPS) throw new RangeError(`bad gstRateBps ${tax.gstRateBps}`);

  const discount = input.discountPaise ?? 0;
  assertPaise('discountPaise', discount);
  const offer = input.offerDiscountPaise ?? 0;
  assertPaise('offerDiscountPaise', offer);
  // BD-159 a, BD-160 e: all discounts together never more than the food minus ₹1, so the bill still has food on it
  const off = discount + offer;
  if (off > 0 && off > subtotal - 100) throw new RangeError(`discount ${off} not below subtotal ${subtotal} - 100`);

  // MOV against the subtotal, before any fee or discount (PRD:L78; BD-159 a).
  if (subtotal < zone.minOrderValuePaise) return { ok: false, code: 'BELOW_MINIMUM_ORDER_VALUE' };

  const deliveryFee = zone.freeDeliveryAbovePaise !== null && subtotal >= zone.freeDeliveryAbovePaise ? 0 : zone.deliveryFeePaise;
  const gross = subtotal - off + packaging + deliveryFee; // BD-159 b, BD-160 f: GST after the discounts (s.15(3)(a))
  assertPaise('gross', gross * Math.max(1, tax.gstRateBps));

  let total: number;
  let gst: number;
  let taxable: number;
  switch (tax.gstMode) {
    case 'INCLUSIVE':
      total = gross;
      gst = roundHalfUp(gross * tax.gstRateBps, MAX_BPS + tax.gstRateBps);
      taxable = total - gst;
      break;
    case 'EXCLUSIVE':
      gst = roundHalfUp(gross * tax.gstRateBps, MAX_BPS);
      taxable = gross;
      total = roundHalfUp(gross + gst, 100) * 100;
      break;
    case 'COMPOSITION':
    case 'UNREGISTERED':
      total = gross;
      gst = 0;
      taxable = gross;
      break;
    default: {
      const never: never = tax.gstMode;
      throw new RangeError(`unknown gst_mode ${String(never)}`);
    }
  }
  const cgst = Math.floor(gst / 2);
  const sgst = gst - cgst;
  const roundOff = total - (taxable + cgst + sgst);

  // RT-14 max gate applies to the final payable total.
  if (total > limits.maxOrderValuePaise) return { ok: false, code: 'ORDER_VALUE_EXCEEDS_MAX' };

  return {
    ok: true,
    breakdown: {
      subtotal_paise: subtotal, discount_paise: discount, offer_discount_paise: offer, packaging_fee_paise: packaging, delivery_fee_paise: deliveryFee, taxable_value_paise: taxable,
      cgst_paise: cgst, sgst_paise: sgst, round_off_paise: roundOff, total_paise: total, gst_mode: tax.gstMode,
    },
    codAllowed: total <= limits.maxCodOrderValuePaise,
    invoiceType: tax.gstMode === 'INCLUSIVE' || tax.gstMode === 'EXCLUSIVE' ? 'TAX_INVOICE' : 'BILL_OF_SUPPLY',
  };
}

/** A coupon rule as stored (BD-159 a): FLAT = amountPaise off; PERCENT = percentBps of the food, capped by maxDiscountPaise. */
export interface CouponRule { kind: 'FLAT' | 'PERCENT'; amountPaise: number | null; percentBps: number | null; maxDiscountPaise: number | null; minSubtotalPaise: number }
export type CouponDiscount = { ok: true; discountPaise: number } | { ok: false; reason: 'BELOW_MINIMUM'; shortfallPaise: number } | { ok: false; reason: 'NOTHING_TO_DISCOUNT' };
/** BD-160: a code for chosen dishes refuses a cart without them. */
export type DishCouponDiscount = CouponDiscount | { ok: false; reason: 'NOT_FOR_THESE_DISHES' };

/**
 * The discount an all-food coupon gives. Its minimum is judged on the food at menu prices; a % works on the food after
 * the dish cuts (BD-160 b); never more than food − cuts − ₹1 (BD-160 e).
 */
export function couponDiscountPaise(rule: CouponRule, subtotalPaise: number, alreadyOffPaise = 0): CouponDiscount {
  assertPaise('subtotal', subtotalPaise, 1);
  assertPaise('alreadyOffPaise', alreadyOffPaise);
  assertPaise('minSubtotalPaise', rule.minSubtotalPaise);
  let raw: number;
  if (rule.kind === 'FLAT') {
    if (rule.amountPaise === null) throw new RangeError('FLAT coupon without amountPaise');
    assertPaise('amountPaise', rule.amountPaise, 1);
    raw = rule.amountPaise;
  } else {
    if (rule.percentBps === null || !Number.isSafeInteger(rule.percentBps) || rule.percentBps < 1 || rule.percentBps > MAX_BPS) throw new RangeError(`bad percentBps ${String(rule.percentBps)}`);
    raw = roundHalfUp(Math.max(0, subtotalPaise - alreadyOffPaise) * rule.percentBps, MAX_BPS);
    if (rule.maxDiscountPaise !== null) { assertPaise('maxDiscountPaise', rule.maxDiscountPaise, 1); raw = Math.min(raw, rule.maxDiscountPaise); }
  }
  if (subtotalPaise < rule.minSubtotalPaise) return { ok: false, reason: 'BELOW_MINIMUM', shortfallPaise: rule.minSubtotalPaise - subtotalPaise };
  const discount = Math.min(raw, subtotalPaise - alreadyOffPaise - 100);
  return discount > 0 ? { ok: true, discountPaise: discount } : { ok: false, reason: 'NOTHING_TO_DISCOUNT' };
}

// ------------------------------------------------------------------------------------------- dish offers (BD-160)

/** A dish price cut as stored: ₹ or % off each plate of one dish (variantId null = every portion). */
export interface OfferRule { id: string; itemId: string; variantId: string | null; kind: 'FLAT' | 'PERCENT'; amountPaise: number | null; percentBps: number | null; maxPlates: number | null }
export interface PlateLine { itemId: string; variantId: string; unitPricePaise: number; qty: number }
/** One cart line after the cuts: which offer, how much off the line, and its plates at the prices charged. */
export interface LineCut { offerId: string | null; cutPaise: number; plates: Array<{ unitPricePaise: number; qty: number }> }

/** ₹ or % off one plate, never leaving it under ₹1 (BD-160 c). */
function plateCut(rule: Pick<OfferRule, 'kind' | 'amountPaise' | 'percentBps'>, pricePaise: number, what: string): number {
  let cut: number;
  if (rule.kind === 'FLAT') {
    if (rule.amountPaise === null) throw new RangeError(`FLAT ${what} without amountPaise`);
    assertPaise('amountPaise', rule.amountPaise, 1);
    cut = rule.amountPaise;
  } else {
    if (rule.percentBps === null || !Number.isSafeInteger(rule.percentBps) || rule.percentBps < 1 || rule.percentBps > MAX_BPS) throw new RangeError(`bad percentBps ${String(rule.percentBps)}`);
    cut = roundHalfUp(pricePaise * rule.percentBps, MAX_BPS);
  }
  return Math.max(0, Math.min(cut, pricePaise - 100));
}

/**
 * The dish price cuts on a cart (BD-160 c): per plate; the biggest cut wins when several offers fit a plate; "at most
 * N plates" takes the cut on the dearest N plates of that offer, across lines (ties: the earlier line first).
 */
export function dishOfferCuts(lines: readonly PlateLine[], offers: readonly OfferRule[]): { lines: LineCut[]; totalPaise: number } {
  for (const o of offers) {
    plateCut(o, 100_000, 'offer'); // validates the rule even when no line uses it
    if (o.maxPlates !== null) assertPaise('maxPlates', o.maxPlates, 1);
  }
  const best = lines.map((l, i) => {
    assertPaise(`lines[${i}].unitPricePaise`, l.unitPricePaise, 1);
    assertPaise(`lines[${i}].qty`, l.qty, 1);
    let pick: { o: OfferRule; cut: number } | null = null;
    for (const o of offers) {
      if (o.itemId !== l.itemId || (o.variantId !== null && o.variantId !== l.variantId)) continue;
      const cut = plateCut(o, l.unitPricePaise, 'offer');
      if (cut > 0 && (pick === null || cut > pick.cut)) pick = { o, cut };
    }
    return pick;
  });
  const cutPlates = lines.map(() => 0); // how many plates of each line get the cut
  for (const o of offers) {
    const mine = lines.map((l, i) => ({ l, i })).filter(({ i }) => best[i]?.o === o);
    let left = o.maxPlates ?? Number.MAX_SAFE_INTEGER;
    for (const { l, i } of [...mine].sort((a, b) => b.l.unitPricePaise - a.l.unitPricePaise || a.i - b.i)) {
      const n = Math.min(l.qty, left);
      cutPlates[i] = n;
      left -= n;
    }
  }
  let total = 0;
  const out = lines.map((l, i): LineCut => {
    const b = best[i];
    const n = cutPlates[i]!;
    if (b === null || b === undefined || n === 0) return { offerId: null, cutPaise: 0, plates: [{ unitPricePaise: l.unitPricePaise, qty: l.qty }] };
    const plates = [{ unitPricePaise: l.unitPricePaise - b.cut, qty: n }];
    if (n < l.qty) plates.push({ unitPricePaise: l.unitPricePaise, qty: l.qty - n });
    total += b.cut * n;
    return { offerId: b.o.id, cutPaise: b.cut * n, plates };
  });
  return { lines: out, totalPaise: total };
}

/**
 * A code for chosen dishes (BD-160 c): ₹ or % off each of their plates at the price after its cut, capped per order by
 * maxDiscountPaise; the minimum on the food at menu prices (d); all discounts ≤ food − ₹1 (e).
 */
export function dishCouponDiscountPaise(rule: CouponRule, o: { subtotalPaise: number; alreadyOffPaise: number; plates: ReadonlyArray<{ unitPricePaise: number; qty: number }> }): DishCouponDiscount {
  assertPaise('subtotal', o.subtotalPaise, 1);
  assertPaise('alreadyOffPaise', o.alreadyOffPaise);
  assertPaise('minSubtotalPaise', rule.minSubtotalPaise);
  let raw = 0;
  for (const [i, p] of o.plates.entries()) {
    assertPaise(`plates[${i}].unitPricePaise`, p.unitPricePaise, 1);
    assertPaise(`plates[${i}].qty`, p.qty, 1);
    raw += plateCut(rule, p.unitPricePaise, 'coupon') * p.qty;
  }
  if (rule.maxDiscountPaise !== null) { assertPaise('maxDiscountPaise', rule.maxDiscountPaise, 1); raw = Math.min(raw, rule.maxDiscountPaise); }
  if (o.plates.length === 0) return { ok: false, reason: 'NOT_FOR_THESE_DISHES' };
  if (o.subtotalPaise < rule.minSubtotalPaise) return { ok: false, reason: 'BELOW_MINIMUM', shortfallPaise: rule.minSubtotalPaise - o.subtotalPaise };
  const discount = Math.min(raw, o.subtotalPaise - o.alreadyOffPaise - 100);
  return discount > 0 ? { ok: true, discountPaise: discount } : { ok: false, reason: 'NOTHING_TO_DISCOUNT' };
}
