// What staff see of an order (#26-#28, BD-08.5). One query, two shapes: the kitchen shape is built from its own field
// list, so a column added for the Counter can never reach KOT by accident (BD-R23).
import { sql, type DB, type Kysely } from '@bvr/db';
import { customerDataOf, noteHoldsCustomerData } from '@bvr/fsm';
import type { KitchenOrder, OrderDetail, StaffRole } from '@bvr/contracts';

interface Row {
  id: string; display_code: string; area_tag: string; status: OrderDetail['status']; version: number; kitchen_mode_snapshot: OrderDetail['kitchen_mode_snapshot'];
  kot_emergency_flagged: boolean; created_at: Date; updated_at: Date; kot_printed_at: Date | null; kds_cancel_acked_at: Date | null; delivered_at: Date | null;
  special_instructions: string | null; items: Array<Record<string, unknown>>;
  exception_reasons: OrderDetail['exception_reasons']; payment_mode: OrderDetail['payment_mode']; failure_fault_class: OrderDetail['failure_fault_class'];
  refund_eligibility: OrderDetail['refund_eligibility'];
  customer_name: string; customer_phone_e164: string; address: Record<string, unknown>;
  pricing: OrderDetail['pricing']; assignment: OrderDetail['assignment']; cod: OrderDetail['cod']; refund: OrderDetail['refund'];
  print_jobs: OrderDetail['print_jobs'] | null;
}
export interface OrderFilter { id?: string; status?: readonly string[] | undefined; dateIst?: string | undefined; before?: string | undefined; limit: number }

async function rows(db: Kysely<DB>, f: OrderFilter): Promise<Row[]> {
  const status = f.status ? [...f.status] : null;
  const day = f.dateIst ?? null;
  return (await sql<Row>`
    SELECT o.id::text AS id, o.display_code, o.area_tag, o.status, o.version, o.kitchen_mode_snapshot, o.kot_emergency_flagged, o.created_at, o.updated_at,
           o.kot_printed_at, o.kds_cancel_acked_at, o.delivered_at, o.special_instructions, o.items_snapshot_json AS items, o.exception_reasons, o.payment_mode,
           o.failure_fault_class, o.refund_eligibility, o.customer_name, o.customer_phone_e164, o.delivery_address_json AS address,
           jsonb_build_object('subtotal_paise', o.subtotal_paise, 'packaging_fee_paise', o.packaging_fee_paise, 'delivery_fee_paise', o.delivery_fee_paise,
                              'taxable_value_paise', o.taxable_value_paise, 'cgst_paise', o.cgst_paise, 'sgst_paise', o.sgst_paise, 'round_off_paise', o.round_off_paise,
                              'total_paise', o.total_paise, 'gst_mode', o.gst_mode, 'discount_paise', o.discount_paise) AS pricing,
           (SELECT jsonb_build_object('id', a.id, 'status', a.status, 'version', a.version, 'rider_id', a.rider_id, 'rider_name', s.name, 'rider_phone_e164', s.phone_e164,
                                      'otp_attempts', a.otp_attempts, 'otp_resend_count', a.otp_resend_count, 'assigned_at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                                      'started_at', to_char(a.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
              FROM delivery_assignments a JOIN staff_users s ON s.id = a.rider_id WHERE a.order_id = o.id ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS assignment,
           (SELECT jsonb_build_object('status', c.status, 'expected_paise', c.expected_paise) FROM cod_settlements c WHERE c.order_id = o.id) AS cod,
           (SELECT jsonb_build_object('id', r.id, 'refund_id', r.refund_id, 'status', r.status, 'amount_paise', r.amount_paise, 'refund_speed', r.refund_speed,
                                      'reason', r.reason, 'failure_reason', r.failure_reason)
              FROM refund_ledger r WHERE r.order_id = o.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS refund,
           (SELECT jsonb_agg(jsonb_build_object('id', p.id, 'job_type', p.job_type, 'printer_role', p.printer_role, 'status', p.status, 'created_at', p.created_at) ORDER BY p.id)
              FROM print_jobs p WHERE p.order_id = o.id) AS print_jobs
      FROM orders o
     WHERE (${f.id ?? null}::uuid IS NULL OR o.id = ${f.id ?? null}::uuid)
       AND (${status}::text[] IS NULL OR o.status = ANY(${status}::text[]))
       AND (${day}::date IS NULL OR (o.created_at >= (${day}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
                                 AND o.created_at < (${day}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))
       AND (${f.before ?? null}::uuid IS NULL OR o.id < ${f.before ?? null}::uuid)
     ORDER BY o.id DESC LIMIT ${f.limit}`.execute(db)).rows;
}

const iso = (d: Date | null) => (d === null ? null : d.toISOString());
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown) => (typeof v === 'string' ? v : null);
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : 0);

const line = (l: Record<string, unknown>) => ({
  name: str(l['name']), name_te: strOrNull(l['name_te']), variant_label: str(l['variant_label']), variant_label_te: strOrNull(l['variant_label_te']),
  diet_type: strOrNull(l['diet_type']), qty: int(l['qty']), note: strOrNull(l['note']) || null, // BD-143
});
const common = (r: Row) => ({
  id: r.id, display_code: r.display_code, area_tag: r.area_tag, status: r.status, version: r.version, kitchen_mode_snapshot: r.kitchen_mode_snapshot,
  kot_emergency_flagged: r.kot_emergency_flagged, created_at: r.created_at.toISOString(), updated_at: r.updated_at.toISOString(),
  kot_printed_at: iso(r.kot_printed_at), kds_cancel_acked_at: iso(r.kds_cancel_acked_at),
});

function kitchenView(r: Row): KitchenOrder {
  const items = r.items.map(line);
  const customer = customerDataOf({ name: r.customer_name, phone: r.customer_phone_e164, address: r.address, areaTag: r.area_tag });
  // BD-144 (owner): the kitchen sees food only, so the order note stays with the Counter. BD-59 + BD-143: the dish notes
  // are screened together; one that names the customer withholds them all
  const withheld = items.some((i) => i.note !== null && noteHoldsCustomerData(i.note, customer));
  return { ...common(r), special_instructions: null, note_withheld: withheld, items: withheld ? items.map((i) => ({ ...i, note: null })) : items } as KitchenOrder;
}

function fullView(r: Row): OrderDetail {
  return {
    ...common(r), special_instructions: r.special_instructions,
    items: r.items.map((l) => ({ ...line(l), unit_price_paise: int(l['unit_price_paise']), line_total_paise: int(l['line_total_paise']) })),
    exception_reasons: r.exception_reasons, payment_mode: r.payment_mode, delivered_at: iso(r.delivered_at), failure_fault_class: r.failure_fault_class,
    refund_eligibility: r.refund_eligibility,
    customer: { name: r.customer_name, phone_e164: r.customer_phone_e164, address: r.address },
    pricing: r.pricing, assignment: r.assignment, cod: r.cod, refund: r.refund,
    print_jobs: (r.print_jobs ?? []).map((p) => ({ ...p, created_at: new Date(p.created_at).toISOString() })),
  } as OrderDetail;
}

/** Only COUNTER and ADMIN get customer data; any other role gets the kitchen shape. */
const viewFor = (role: StaffRole) => (r: Row): OrderDetail | KitchenOrder => (role === 'COUNTER' || role === 'ADMIN' ? fullView(r) : kitchenView(r));

export async function orderForStaff(db: Kysely<DB>, id: string, role: StaffRole): Promise<OrderDetail | KitchenOrder | null> {
  const r = (await rows(db, { id, limit: 1 }))[0];
  return r ? viewFor(role)(r) : null;
}

/** Newest first by order id (UUIDv7: creation order), so a page never shifts when new orders arrive. */
export async function ordersForStaff(db: Kysely<DB>, f: Omit<OrderFilter, 'id'>, role: StaffRole) {
  const r = await rows(db, { ...f, limit: f.limit + 1 });
  const page = r.slice(0, f.limit);
  const more = r.length > f.limit;
  return { data: page.map(viewFor(role)), pagination: { limit: f.limit, next_cursor: more ? page[page.length - 1]!.id : null, has_more: more } };
}
