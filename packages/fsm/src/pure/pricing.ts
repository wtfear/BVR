// Pricing + GST (PRD §2.2, PRD:L66-L95). BD-05: NULL free threshold = always charge the zone fee.
// BD-R28: generic rate formula — INCLUSIVE gst = roundHalfUp(gross·bps, 10000+bps); EXCLUSIVE gst =
// roundHalfUp(gross·bps, 10000) and total rounds half-up to whole rupees. The odd paisa goes to SGST.
import type { GstMode } from '@bvr/contracts/types';
import { assertPaise, roundHalfUp } from './money.js';

export interface CartLine { unitPricePaise: number; qty: number; packagingFeePaise: number }
/** delivery_zones columns (0003): fee and MOV are NOT NULL; free threshold is nullable (BD-05). */
export interface ZonePricing { deliveryFeePaise: number; minOrderValuePaise: number; freeDeliveryAbovePaise: number | null }
export interface PricingLimits { maxOrderValuePaise: number; maxCodOrderValuePaise: number }
export interface PricingInput { lines: CartLine[]; zone: ZonePricing; limits: PricingLimits; tax: { gstMode: GstMode; gstRateBps: number } }

/** Same field names as contracts PricingBreakdownSchema (API §5). */
export interface PricingBreakdown {
  subtotal_paise: number; packaging_fee_paise: number; delivery_fee_paise: number; taxable_value_paise: number;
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

  // MOV against the subtotal, before any fee (PRD:L78).
  if (subtotal < zone.minOrderValuePaise) return { ok: false, code: 'BELOW_MINIMUM_ORDER_VALUE' };

  const deliveryFee = zone.freeDeliveryAbovePaise !== null && subtotal >= zone.freeDeliveryAbovePaise ? 0 : zone.deliveryFeePaise;
  const gross = subtotal + packaging + deliveryFee;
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
      subtotal_paise: subtotal, packaging_fee_paise: packaging, delivery_fee_paise: deliveryFee, taxable_value_paise: taxable,
      cgst_paise: cgst, sgst_paise: sgst, round_off_paise: roundOff, total_paise: total, gst_mode: tax.gstMode,
    },
    codAllowed: total <= limits.maxCodOrderValuePaise,
    invoiceType: tax.gstMode === 'INCLUSIVE' || tax.gstMode === 'EXCLUSIVE' ? 'TAX_INVOICE' : 'BILL_OF_SUPPLY',
  };
}
