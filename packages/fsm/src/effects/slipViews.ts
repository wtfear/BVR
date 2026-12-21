// What a thermal slip may show (Slice 2.9, BD-59, BD-74). Two separate types, so the compiler keeps customer data
// off kitchen slips: KotView has no name, phone or address field at all (NFR §6.4; BD-R22/R23), and its free text
// (note, reason) has already been screened by queueSlip.
import type { BillSlipConfig, KotSlipConfig } from '@bvr/contracts';
import type { GstMode, PaymentMode, PrintJobType } from '@bvr/contracts/types';

export type BillJobType = Extract<PrintJobType, 'ORDER_BILL' | 'REPRINT'>;
export type KotJobType = Exclude<PrintJobType, BillJobType>;
export const isKotJob = (t: PrintJobType): t is KotJobType => t !== 'ORDER_BILL' && t !== 'REPRINT';

/** `note`: the customer's request for this one dish (BD-143), already screened on kitchen slips. */
export interface SlipLine { qty: number; name: string; variant: string; note?: string | null }

export interface KotView {
  displayCode: string;
  areaTag: string;
  atMs: number;
  items: SlipLine[];
  /** FALLBACK = E26: a kitchen slip printed on the Counter printer. */
  copy: 'ORIGINAL' | 'REPRINT' | 'FALLBACK';
  note: string | null;
  /** Cancel slips only. */
  reason: string | null;
  /** store_settings.print_slip_config.kot (BD-75); ignored on cancel slips. */
  template?: KotSlipConfig;
}

/**
 * The Counter bill (COUNTER_BILL only). BD-144 (owner): the customer's name and phone only; no address, note or
 * rider on paper (the rider app has them). The type has no such fields, so they cannot be printed by accident.
 */
export interface BillView {
  displayCode: string;
  areaTag: string;
  orderedAtMs: number;
  paymentMode: PaymentMode;
  /** COD already collected at the door (a reprint). */
  codPaid?: boolean;
  items: Array<SlipLine & { totalPaise: number }>;
  subtotalPaise: number;
  /** BD-160 k: the dish price cuts, one minus line above the coupon. Absent or 0 = none. */
  offerDiscountPaise?: number;
  /** BD-159: a coupon on the food; printed as its own minus line. Absent or 0 = no coupon. */
  discountPaise?: number;
  couponCode?: string | null;
  packagingFeePaise: number;
  deliveryFeePaise: number;
  taxableValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  gstMode: GstMode;
  /** The live setting; the renderer prints it only if it explains the order's frozen tax. */
  gstRateBps: number | null;
  sacCode: string;
  customerName: string;
  customerPhone: string;
  /** name = the trade name shown big; legalName is added under it when it differs. */
  merchant: { name: string; legalName: string; addressLine: string; phone: string; gstin: string; fssai: string };
  /** store_settings.print_slip_config.bill (BD-75). */
  template?: BillSlipConfig;
  /** BD-142: a reprint is one copy, whatever the setting. */
  reprint?: boolean;
}

/** ESC/POS bytes as a Latin-1 string (one char = one byte). The api supplies it; the writer stores it as Base64. */
export interface SlipRenderer {
  bill(view: BillView): string;
  kot(jobType: KotJobType, view: KotView): string;
}
