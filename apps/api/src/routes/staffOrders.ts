// Staff order routes #26-#30 (Slice 2.10, BD-76): API:L175-L179; C1 SM3/SM4 rows; BD-R19, BD-R23, BD-07c, E26; G4.
import { sql, type DB, type Kysely } from '@bvr/db';
import { GatewayError, actorMayTake, appendEvent, assignmentMachine, lockRows, orderMachine, queueSlip, refundMachine, runClassA, type Command } from '@bvr/fsm';
import {
  OrderIdParamsSchema, PRINTER_ROLES, ReprintBodySchema, STAFF_ASSIGNMENT_EVENTS, StaffOrdersQuerySchema, TransitionBodySchema,
  type PrinterRole, type ReprintResponse, type StaffRole, type TransitionBody,
} from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { claimFor, commandClassA, sendOut, type BridgeDeps } from '../bridge.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { orderForStaff, ordersForStaff } from '../staff/orderView.js';
import { riderDuty } from '../staff/riderView.js';

type Event = TransitionBody['event'];
const ASSIGNMENT_EVENTS: ReadonlySet<string> = new Set(STAFF_ASSIGNMENT_EVENTS);
const machineOf = (e: Event) => (e === 'ADMIN_DISCRETIONARY_REFUND' ? refundMachine : ASSIGNMENT_EVENTS.has(e) ? assignmentMachine : orderMachine);

/** The C1 rows decide who may send an event (G4): no second role table to drift from them. */
export const mayStaffSend = (role: StaffRole, e: Event): boolean =>
  (machineOf(e).transitions as ReadonlyArray<{ event: string; actors: readonly string[] }>).some((t) => t.event === e && actorMayTake(t.actors, role)); // BD-154

const opt = <K extends string, V>(k: K, v: V | undefined) => (v === undefined ? {} : { [k]: v }) as { [P in K]?: V };

/** Before the food leaves: an order the kitchen is (or should be) working on. */
const KITCHEN_ACTIVE = ['KOT_SENT', 'KOT_REJECT_REQUESTED', 'KOT_ACCEPTED', 'KOT_PREPARING', 'KOT_PACKED'];
const REPRINT_IN = {
  REPRINT: ['DISPATCHED', 'DELIVERED'], KOT_REPRINT: KITCHEN_ACTIVE, KOT_CANCEL_SLIP: ['CANCELLED_BY_COUNTER'],
} as const satisfies Record<string, readonly string[]>;

export function registerStaffOrderRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; events: StaffEventSink }): void {
  const { db, bridge, events } = deps;

  routes.register(26, { handler: async (req) => {
    const q = StaffOrdersQuerySchema.parse(req.query);
    return ordersForStaff(db, { status: q.status, dateIst: q.date_ist, before: q.cursor, limit: q.limit }, req.staff!.role);
  } });

  routes.register(27, { handler: async (req) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const o = await orderForStaff(db, id, req.staff!.role);
    if (!o) throw new ApiError('NOT_FOUND');
    return o;
  } });

  routes.register(28, { handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const b = TransitionBodySchema.parse(req.body);
    const staff = req.staff!;
    if (!mayStaffSend(staff.role, b.event)) throw new ApiError('FORBIDDEN_ROLE');
    const common = {
      event: b.event, actor: staff.role, actorId: staff.id, expectedVersion: b.expected_version,
      facts: {
        ...opt('reason', b.reason), ...opt('note', b.note), ...opt('verbalKitchenStopConfirmed', b.verbal_kitchen_stop_confirmed), ...opt('forceMarkOnDuty', b.force_mark_on_duty),
        ...opt('failureFaultClass', b.failure_fault_class), ...opt('voiceVerified', b.voice_verified), ...opt('overrideReason', b.override_reason),
        ...opt('custodyConfirmed', b.custody_confirmed), ...opt('disputeNote', b.dispute_note), ...opt('cashReturnedToCustomer', b.cash_returned),
        // C1:L295 "phone verify + food-return check", in the body's own words (BD-76)
        ...opt('phoneVerified', b.voice_verified), ...opt('foodReturnChecked', b.custody_confirmed),
      },
    };
    let cmd: Command;
    if (b.event === 'ADMIN_DISCRETIONARY_REFUND') cmd = { ...common, machine: 'refund', id: null, data: { orderId: id } };
    else if (ASSIGNMENT_EVENTS.has(b.event)) {
      // the newest assignment; if it changes before the command locks it, its version or status no longer fits
      const r = (await sql<{ aid: string | null }>`
        SELECT (SELECT a.id FROM delivery_assignments a WHERE a.order_id = o.id AND a.status <> 'REVOKED' ORDER BY a.created_at DESC, a.id DESC LIMIT 1)::text AS aid
          FROM orders o WHERE o.id = ${id}::uuid`.execute(db)).rows[0];
      if (!r) throw new ApiError('NOT_FOUND');
      if (r.aid === null) throw new ApiError('INVALID_STATE_TRANSITION', { details: { reason: 'NO_ASSIGNMENT' } });
      cmd = { ...common, machine: 'assignment', id: r.aid, data: opt('riderId', b.rider_id) };
    } else cmd = { ...common, machine: 'order', id, data: opt('riderId', b.rider_id) };

    // only the order id is stored for a replay: the idempotency table never holds customer data
    const out = await commandClassA(bridge, claimFor(req), cmd, async () => ({ status: 200, body: { order_id: id } }));
    if ('error' in out) return sendOut(reply, out);
    if (!out.replayed && b.event === 'ASSIGN_RIDER_DISPATCH' && b.force_mark_on_duty === true && b.rider_id !== undefined) {
      const duty = await riderDuty(db, b.rider_id);
      if (duty) events.publish('RIDER_DUTY_UPDATED', duty);
    }
    return { order: await orderForStaff(db, id, staff.role) };
  } });

  // #29: the KDS card's [ACKNOWLEDGE] (UX:L178). Not a status change: one stamp, one audit row; a repeat answers the first stamp.
  routes.register(29, { handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const staff = req.staff!;
    const res = await runClassA(db, bridge.ports, claimFor(req), async (tx) => {
      const row = (await lockRows(tx, 'orders', [id])).get(id.toLowerCase());
      if (!row) throw new GatewayError('NOT_FOUND');
      const o = (await sql<{ mode: string | null; at: Date | null }>`SELECT kitchen_mode_snapshot AS mode, kds_cancel_acked_at AS at FROM orders WHERE id = ${id}::uuid`.execute(tx.trx)).rows[0]!;
      if (row.status !== 'CANCELLED_BY_COUNTER' || o.mode !== 'KDS') throw new GatewayError('INVALID_STATE_TRANSITION', { current: row });
      let at = o.at;
      if (at === null) {
        at = (await sql<{ at: Date }>`UPDATE orders SET kds_cancel_acked_at = now(), updated_at = now() WHERE id = ${id}::uuid RETURNING kds_cancel_acked_at AS at`.execute(tx.trx)).rows[0]!.at;
        await appendEvent(tx, { aggregate: 'order', aggregateId: id, orderId: id, fromStatus: row.status, toStatus: row.status, actorRole: staff.role, actorId: staff.id,
          metadata: { event: 'KDS_CANCEL_ACK', version: row.version } });
      }
      return { code: 200, body: { kds_cancel_acked_at: at.toISOString() } };
    });
    return reply.code(res.code).send(res.body);
  } });

  // #30: a new print job, never a second KOT_SLIP (API:L179). E26: the Counter may send kitchen slips to its own printer.
  routes.register(30, { handler: async (req, reply) => {
    const { id } = OrderIdParamsSchema.parse(req.params);
    const b = ReprintBodySchema.parse(req.body);
    const bill = b.job_type === 'REPRINT';
    const role = (b.target_printer_role ?? (bill ? 'COUNTER_BILL' : 'KITCHEN_KOT')) as PrinterRole;
    if (!PRINTER_ROLES.includes(role) || (bill && role !== 'COUNTER_BILL')) throw new ApiError('INVALID_PRINTER_ROLE');
    const res = await runClassA(db, bridge.ports, claimFor(req), async (tx) => {
      const row = (await lockRows(tx, 'orders', [id])).get(id.toLowerCase());
      if (!row) throw new GatewayError('NOT_FOUND');
      const refuse = (detail: string) => new GatewayError('INVALID_STATE_TRANSITION', { current: row, detail });
      if (!(REPRINT_IN[b.job_type] as readonly string[]).includes(row.status)) throw refuse('NOT_PRINTABLE_IN_THIS_STATE');
      let why: string | null = null;
      if (b.job_type === 'KOT_CANCEL_SLIP') {
        // E25 queued one only if the kitchen had been told to cook; otherwise there is nothing to stop
        const told = (await sql`SELECT 1 FROM print_jobs WHERE order_id = ${id}::uuid AND job_type = 'KOT_CANCEL_SLIP' LIMIT 1`.execute(tx.trx)).rows.length > 0;
        if (!told) throw refuse('KITCHEN_WAS_NOT_TOLD');
        why = (await sql<{ reason: string | null }>`SELECT reason FROM order_state_events WHERE order_id = ${id}::uuid AND aggregate = 'order' AND to_status = 'CANCELLED_BY_COUNTER'
                                                     ORDER BY event_seq LIMIT 1`.execute(tx.trx)).rows[0]?.reason ?? null;
      }
      const j = await queueSlip(tx, bridge.exec.slips, { orderId: id, jobType: b.job_type, printerRole: role, reason: why });
      return { code: 201, body: { print_job_id: j.id, printer_role: role, job_type: b.job_type, status: 'PENDING' } satisfies ReprintResponse };
    });
    return reply.code(res.code).send(res.body);
  } });
}
