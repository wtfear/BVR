// What a thermal slip may show (Slice 2.9, BD-59, BD-74). Two separate types, so the compiler keeps customer data
// off kitchen slips: KotView has no name, phone or address field at all (NFR §6.4; BD-R22/R23), and its free text
// (note, reason) has already been screened by queueSlip.
import type { GstMode, PaymentMode, PrintJobType } from '@bvr/contracts/types';

export type BillJobType = Extract<PrintJobType, 'ORDER_BILL' | 'REPRINT'>;
export type KotJobType = Exclude<PrintJobType, BillJobType>;
export const isKotJob = (t: PrintJobType): t is KotJobType => t !== 'ORDER_BILL' && t !== 'REPRINT';

export interface SlipLine { qty: number; name: string; variant: string }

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
}

/** The bill goes to the rider and the customer (COUNTER_BILL only), so it carries the delivery details. */
export interface BillView {
  displayCode: string;
  areaTag: string;
  orderedAtMs: number;
  riderFirstName: string | null;
  paymentMode: PaymentMode;
  items: Array<SlipLine & { totalPaise: number }>;
  subtotalPaise: number;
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
  note: string | null;
  customerName: string;
  customerPhone: string;
  houseNo: string;
  colonyOrStreet: string;
  landmark: string;
  merchant: { name: string; addressLine: string; phone: string; gstin: string; fssai: string };
}

/** ESC/POS bytes as a Latin-1 string (one char = one byte). The api supplies it; the writer stores it as Base64. */
export interface SlipRenderer {
  bill(view: BillView): string;
  kot(jobType: KotJobType, view: KotView): string;
}
