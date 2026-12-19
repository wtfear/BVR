// Print job writer + E25 cancel (Slice 1.10b; C1 SM7 L438-460, BD-07c, E26).
// Printer roles: bills on COUNTER_BILL; kitchen slips on either (E26, C1:L1025: KOT_REPRINT and KOT_CANCEL_SLIP go
// to COUNTER_BILL when the kitchen printer is down).
// BD-R22/R23: any KOT-type payload carries zero customer data on every printer; the writer checks the payload
// against the order's own name, phone and address before inserting (NFR §6.4 L198: zero phone/address).
// Payloads are raw ESC/POS bytes from the api's renderer (2.9) and are stored as Base64 (C1:L452).
import { sql } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import { readPrintSlipConfig } from '@bvr/contracts';
import type { GstMode, PaymentMode, PrintJobType, PrinterRole } from '@bvr/contracts/types';
import type { TxCtx } from '../gateway/transaction.js';
import { GatewayError } from '../gateway/errors.js';
import { planKotCancel, type KotCancelPlan, type KotJobView } from '../machines/e25.js';
import { InvariantViolation, requireParentLock } from './common.js';
import { customerDataOf, findCustomerData, noteHoldsCustomerData, type CustomerData } from '../pure/kotPrivacy.js';
import { isKotJob, type KotView, type SlipLine, type SlipRenderer } from './slipViews.js';

const ROLES: Record<PrintJobType, readonly PrinterRole[]> = {
  ORDER_BILL: ['COUNTER_BILL'], REPRINT: ['COUNTER_BILL'],
  KOT_SLIP: ['KITCHEN_KOT', 'COUNTER_BILL'], KOT_REPRINT: ['KITCHEN_KOT', 'COUNTER_BILL'],
  KOT_CANCEL_SLIP: ['KITCHEN_KOT', 'COUNTER_BILL'],
};
export const MAX_PRINT_PAYLOAD = 16_384;

/** The order's customer data, to keep it off kitchen slips and out of the append-only event log. */
export async function customerOf(tx: TxCtx, orderId: string): Promise<CustomerData> {
  const o = (await sql<{ customer_name: string; customer_phone_e164: string; delivery_address_json: unknown; area_tag: string }>`
    SELECT customer_name, customer_phone_e164, delivery_address_json, area_tag FROM orders WHERE id = ${orderId}::uuid`.execute(tx.trx)).rows[0];
  if (!o) throw new GatewayError('NOT_FOUND', { detail: 'orders' });
  return customerDataOf({ name: o.customer_name, phone: o.customer_phone_e164, address: o.delivery_address_json, areaTag: o.area_tag });
}

export interface PrintInput {
  orderId: string;
  printerRole: PrinterRole;
  jobType: PrintJobType;
  /** ESC/POS bytes, one char per byte. */
  payload: string;
  /** Kitchen slips: text the restaurant prints anyway, so a match inside it is not a leak (BD-74). */
  publicText?: readonly string[];
}

/** Inserts one job; ORDER_BILL and KOT_SLIP are once per order (partial unique indexes), so repeats are no-ops. */
export async function enqueuePrint(tx: TxCtx, i: PrintInput): Promise<{ id: string; inserted: boolean }> {
  requireParentLock(tx, 'enqueuePrint', 'orders');
  if (!ROLES[i.jobType].includes(i.printerRole)) throw new GatewayError('INVALID_PRINTER_ROLE', { detail: `${i.jobType} on ${i.printerRole}` });
  if (i.payload.length === 0 || i.payload.length > MAX_PRINT_PAYLOAD) throw new InvariantViolation('PRINT_PAYLOAD', `length ${i.payload.length}`);
  // eslint-disable-next-line no-control-regex -- one char must be one byte
  if (/[^\x00-\xFF]/.test(i.payload)) throw new InvariantViolation('PRINT_PAYLOAD', 'not a byte string');
  if (isKotJob(i.jobType)) {
    const leak = findCustomerData(i.payload, await customerOf(tx, i.orderId), i.publicText ?? []);
    if (leak !== null) throw new InvariantViolation('KOT_PII', `${leak} on a kitchen slip`);
  }
  const id = uuidv7();
  const r = await sql<{ id: string }>`
    INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status)
    VALUES (${id}::uuid, ${i.orderId}::uuid, ${i.jobType}, ${i.printerRole}, ${Buffer.from(i.payload, 'latin1').toString('base64')}, 'PENDING')
    ON CONFLICT DO NOTHING RETURNING id`.execute(tx.trx);
  if (r.rows[0]) {
    tx.effects.printJobIds.push(r.rows[0].id);
    return { id: r.rows[0].id, inserted: true };
  }
  const ex = (await sql<{ id: string }>`SELECT id FROM print_jobs WHERE order_id = ${i.orderId}::uuid AND job_type = ${i.jobType}`.execute(tx.trx)).rows[0];
  if (!ex) throw new InvariantViolation('PRINT_DEDUP', 'insert conflicted but no row');
  return { id: ex.id, inserted: false };
}

export const NOTE_WITHHELD = 'NOTE WITHHELD - ASK COUNTER';
export const REASON_WITHHELD = 'ASK COUNTER';

export interface SlipRequest { orderId: string; jobType: PrintJobType; printerRole: PrinterRole; reason?: string | null }

/**
 * Renders one slip from the locked order and queues it. A kitchen slip is drawn from a view that has no customer
 * fields; its free text (note, cancel reason) is screened first and withheld if it names the customer (BD-59), so
 * neither a note nor a name can stop an order.
 */
export async function queueSlip(tx: TxCtx, slips: SlipRenderer, r: SlipRequest): Promise<{ id: string; inserted: boolean; noteWithheld: boolean }> {
  requireParentLock(tx, 'queueSlip', 'orders');
  const { orderId, jobType, printerRole } = r;
  if (!isKotJob(jobType)) return { ...(await enqueuePrint(tx, { orderId, jobType, printerRole, payload: await renderBill(tx, slips, orderId, jobType === 'REPRINT') })), noteWithheld: false };

  const o = (await sql<{ display_code: string; area_tag: string; items: unknown; note: string | null; at_ms: number; config: unknown }>`
    SELECT display_code, area_tag, items_snapshot_json AS items, special_instructions AS note, (extract(epoch FROM now()) * 1000)::float8 AS at_ms,
           (SELECT value_json FROM store_settings WHERE key = 'print_slip_config') AS config
      FROM orders WHERE id = ${orderId}::uuid`.execute(tx.trx)).rows[0];
  if (!o) throw new GatewayError('NOT_FOUND', { detail: 'orders' });
  const customer = await customerOf(tx, orderId);
  const cancel = jobType === 'KOT_CANCEL_SLIP';
  const base: KotView = {
    displayCode: o.display_code, areaTag: o.area_tag, atMs: Math.trunc(o.at_ms), items: slipLines(o.items), note: null, reason: null, template: readPrintSlipConfig(o.config).kot,
    copy: printerRole === 'COUNTER_BILL' ? 'FALLBACK' : jobType === 'KOT_REPRINT' ? 'REPRINT' : 'ORIGINAL',
  };
  // the same slip with no free text: everything on it is the restaurant's own
  // BD-143: dish notes are free text too; the restaurant's own slip carries none of them
  const bare = { ...base, items: base.items.map((i) => ({ ...i, note: null })) };
  const publicText = [slips.kot(jobType, { ...bare, note: cancel ? null : '.' })];
  const free = (cancel ? r.reason : o.note)?.trim() || null;
  const dishNotes = cancel ? [] : base.items.map((i) => i.note).filter((n): n is string => typeof n === 'string' && n.trim() !== '');
  const draw = (text: string | null, withNotes: boolean) => {
    const v = withNotes ? base : bare;
    return slips.kot(jobType, cancel ? { ...v, reason: text } : { ...v, note: text });
  };
  let withheld = [free, ...dishNotes].some((n) => n !== null && noteHoldsCustomerData(n, customer));
  let payload = withheld ? '' : draw(free, true);
  // a long word broken over two lines can spell the name only once it is laid out
  if (!withheld && findCustomerData(payload, customer, publicText) !== null) withheld = true;
  if (withheld) payload = draw(cancel ? REASON_WITHHELD : NOTE_WITHHELD, false);
  return { ...(await enqueuePrint(tx, { orderId, jobType, printerRole, payload, publicText })), noteWithheld: withheld && !cancel };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : 0);
const rec = (v: unknown) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});

function slipLines(items: unknown): Array<SlipLine & { totalPaise: number }> {
  return (Array.isArray(items) ? items : []).map((x) => {
    const l = rec(x);
    return { qty: int(l['qty']), name: str(l['name']), variant: str(l['variant_label']), totalPaise: int(l['line_total_paise']), note: str(l['note']) || null }; // BD-143
  });
}

/** The customer has paid: a reprinted bill must not send the rider to collect again (BD-76). */
const COD_PAID = ['CASH_COLLECTED', 'UPI_CONFIRMED', 'SETTLED_VIA_PG', 'HANDED_OVER_TO_COUNTER'];

async function renderBill(tx: TxCtx, slips: SlipRenderer, orderId: string, reprint: boolean): Promise<string> {
  const o = (await sql<{
    display_code: string; area_tag: string; at_ms: number; payment_mode: PaymentMode; items: unknown; gst_mode: GstMode; note: string | null; customer_name: string;
    customer_phone_e164: string; address: unknown; subtotal_paise: number; packaging_fee_paise: number; delivery_fee_paise: number; taxable_value_paise: number;
    cgst_paise: number; sgst_paise: number; round_off_paise: number; total_paise: number; legal: unknown; tax: unknown; config: unknown; rider: string | null; cod: string | null;
  }>`
    SELECT display_code, area_tag, (extract(epoch FROM created_at) * 1000)::float8 AS at_ms, payment_mode, items_snapshot_json AS items, gst_mode, special_instructions AS note,
           customer_name, customer_phone_e164, delivery_address_json AS address, subtotal_paise, packaging_fee_paise, delivery_fee_paise, taxable_value_paise,
           cgst_paise, sgst_paise, round_off_paise, total_paise,
           (SELECT value_json FROM store_settings WHERE key = 'merchant_legal') AS legal, (SELECT value_json FROM store_settings WHERE key = 'tax_config') AS tax,
           (SELECT value_json FROM store_settings WHERE key = 'print_slip_config') AS config,
           (SELECT s.name FROM delivery_assignments a JOIN staff_users s ON s.id = a.rider_id
             WHERE a.order_id = orders.id AND a.status <> 'REVOKED' ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS rider,
           (SELECT status FROM cod_settlements WHERE order_id = orders.id) AS cod
      FROM orders WHERE id = ${orderId}::uuid`.execute(tx.trx)).rows[0];
  if (!o) throw new GatewayError('NOT_FOUND', { detail: 'orders' });
  const [legal, tax, address] = [rec(o.legal), rec(o.tax), rec(o.address)];
  return slips.bill({
    displayCode: o.display_code, areaTag: o.area_tag, orderedAtMs: Math.trunc(o.at_ms), riderFirstName: o.rider?.trim().split(/\s+/)[0] || null, paymentMode: o.payment_mode,
    items: slipLines(o.items), subtotalPaise: o.subtotal_paise, packagingFeePaise: o.packaging_fee_paise, deliveryFeePaise: o.delivery_fee_paise, taxableValuePaise: o.taxable_value_paise,
    cgstPaise: o.cgst_paise, sgstPaise: o.sgst_paise, roundOffPaise: o.round_off_paise, totalPaise: o.total_paise, gstMode: o.gst_mode, codPaid: o.cod !== null && COD_PAID.includes(o.cod),
    gstRateBps: typeof tax['gst_rate_bps'] === 'number' ? tax['gst_rate_bps'] : null, sacCode: str(tax['sac_code']), note: o.note,
    customerName: o.customer_name, customerPhone: o.customer_phone_e164, houseNo: str(address['house_no']), colonyOrStreet: str(address['colony_or_street']), landmark: str(address['landmark']),
    merchant: { name: str(legal['trade_name']) || str(legal['legal_name']), legalName: str(legal['legal_name']), addressLine: str(legal['address_line']), phone: str(legal['support_phone_e164']), gstin: str(legal['gstin']), fssai: str(legal['fssai_number']) },
    template: readPrintSlipConfig(o.config).bill, reprint,
  });
}

/**
 * E25 for a PRINTER_KOT cancel (BD-07c): lock every KOT_SLIP/KOT_REPRINT job of the order (rank 2b, ascending id),
 * skip the PENDING/FAILED ones, and queue exactly one KOT_CANCEL_SLIP if any already reached a printer.
 */
export async function applyKotCancel(tx: TxCtx, orderId: string, renderCancelSlip: () => string): Promise<KotCancelPlan & { cancelJobId: string | null }> {
  requireParentLock(tx, 'applyKotCancel', 'orders');
  const ids = (await sql<{ id: string }>`SELECT id FROM print_jobs WHERE order_id = ${orderId}::uuid AND job_type IN ('KOT_SLIP','KOT_REPRINT') ORDER BY id`.execute(tx.trx)).rows.map((r) => r.id);
  tx.locks.claim('print_jobs', ids);
  const jobs = (await sql<{ id: string; job_type: PrintJobType; printer_role: PrinterRole; status: KotJobView['status'] }>`
    SELECT id, job_type, printer_role, status FROM print_jobs WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx)).rows;
  const plan = planKotCancel(jobs.map((j) => ({ id: j.id, jobType: j.job_type, printerRole: j.printer_role, status: j.status })));
  if (plan.skipJobIds.length > 0) {
    await sql`UPDATE print_jobs SET status = 'STALE_SKIPPED' WHERE id = ANY(${plan.skipJobIds}::uuid[]) AND status IN ('PENDING','FAILED')`.execute(tx.trx);
  }
  let cancelJobId: string | null = null;
  if (plan.enqueueCancelSlip) {
    const ex = (await sql<{ id: string }>`SELECT id FROM print_jobs WHERE order_id = ${orderId}::uuid AND job_type = 'KOT_CANCEL_SLIP'`.execute(tx.trx)).rows[0];
    cancelJobId = ex ? ex.id : (await enqueuePrint(tx, { orderId, printerRole: 'KITCHEN_KOT', jobType: 'KOT_CANCEL_SLIP', payload: renderCancelSlip() })).id;
  }
  return { ...plan, cancelJobId };
}
