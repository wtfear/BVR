// Print job writer + E25 cancel (Slice 1.10b; C1 SM7 L438-460, BD-07c, E26).
// Printer roles: bills on COUNTER_BILL; KOT_CANCEL_SLIP on KITCHEN_KOT; KOT_SLIP / KOT_REPRINT on either
// (E26 sends KOT copies to COUNTER_BILL when the kitchen printer is down).
// BD-R22/R23: any KOT-type payload carries zero customer data on every printer; the writer checks the payload
// against the order's own name, phone and address before inserting (NFR §6.4 L198: zero phone/address).
// Real ESC/POS rendering is the print agent's (Slice 3); payloads come in from a renderer port.
import { sql } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import type { PrintJobType, PrinterRole } from '@bvr/contracts/types';
import type { TxCtx } from '../gateway/transaction.js';
import { GatewayError } from '../gateway/errors.js';
import { planKotCancel, type KotCancelPlan, type KotJobView } from '../machines/e25.js';
import { InvariantViolation, requireParentLock } from './common.js';

const ROLES: Record<PrintJobType, readonly PrinterRole[]> = {
  ORDER_BILL: ['COUNTER_BILL'], REPRINT: ['COUNTER_BILL'],
  KOT_SLIP: ['KITCHEN_KOT', 'COUNTER_BILL'], KOT_REPRINT: ['KITCHEN_KOT', 'COUNTER_BILL'],
  KOT_CANCEL_SLIP: ['KITCHEN_KOT'],
};
const KOT_TYPES: readonly PrintJobType[] = ['KOT_SLIP', 'KOT_REPRINT', 'KOT_CANCEL_SLIP'];
export const MAX_PRINT_PAYLOAD = 16_384;

function strings(v: unknown, out: string[]): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/**
 * Customer values that must never appear on a kitchen slip (case-insensitive; phone by its 10 digits). Whole field
 * values are matched, not single words, so a dish name never trips it. The area tag is exempt: NFR §6.4 prints
 * "Area : RAMAGIRI" on every KOT, and it is the public routing label, often equal to the address locality.
 */
async function kotForbidden(tx: TxCtx, orderId: string): Promise<{ words: string[]; phone: string }> {
  const o = (await sql<{ customer_name: string; customer_phone_e164: string; delivery_address_json: unknown; area_tag: string }>`
    SELECT customer_name, customer_phone_e164, delivery_address_json, area_tag FROM orders WHERE id = ${orderId}::uuid`.execute(tx.trx)).rows[0];
  if (!o) throw new GatewayError('NOT_FOUND', { detail: 'orders' });
  const words = [o.customer_name, ...strings(o.delivery_address_json, [])].map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 3 && s !== o.area_tag.trim().toLowerCase());
  return { words, phone: o.customer_phone_e164.replace(/\D/g, '').slice(-10) };
}

export function assertNoCustomerData(payload: string, f: { words: string[]; phone: string }): void {
  const lower = payload.toLowerCase();
  const digits = payload.replace(/\D/g, '');
  if (f.phone.length === 10 && digits.includes(f.phone)) throw new InvariantViolation('KOT_PII', 'customer phone on a kitchen slip');
  const hit = f.words.find((w) => lower.includes(w));
  if (hit !== undefined) throw new InvariantViolation('KOT_PII', 'customer name or address on a kitchen slip');
}

export interface PrintInput { orderId: string; printerRole: PrinterRole; jobType: PrintJobType; payload: string }

/** Inserts one job; ORDER_BILL and KOT_SLIP are once per order (partial unique indexes), so repeats are no-ops. */
export async function enqueuePrint(tx: TxCtx, i: PrintInput): Promise<{ id: string; inserted: boolean }> {
  requireParentLock(tx, 'enqueuePrint', 'orders');
  if (!ROLES[i.jobType].includes(i.printerRole)) throw new GatewayError('INVALID_PRINTER_ROLE', { detail: `${i.jobType} on ${i.printerRole}` });
  if (i.payload.length === 0 || i.payload.length > MAX_PRINT_PAYLOAD) throw new InvariantViolation('PRINT_PAYLOAD', `length ${i.payload.length}`);
  if (KOT_TYPES.includes(i.jobType)) assertNoCustomerData(i.payload, await kotForbidden(tx, i.orderId));
  const id = uuidv7();
  const r = await sql<{ id: string }>`
    INSERT INTO print_jobs (id, order_id, job_type, printer_role, payload_escpos, status)
    VALUES (${id}::uuid, ${i.orderId}::uuid, ${i.jobType}, ${i.printerRole}, ${i.payload}, 'PENDING')
    ON CONFLICT DO NOTHING RETURNING id`.execute(tx.trx);
  if (r.rows[0]) {
    tx.effects.printJobIds.push(r.rows[0].id);
    return { id: r.rows[0].id, inserted: true };
  }
  const ex = (await sql<{ id: string }>`SELECT id FROM print_jobs WHERE order_id = ${i.orderId}::uuid AND job_type = ${i.jobType}`.execute(tx.trx)).rows[0];
  if (!ex) throw new InvariantViolation('PRINT_DEDUP', 'insert conflicted but no row');
  return { id: ex.id, inserted: false };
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
