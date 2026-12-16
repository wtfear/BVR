// Rider duty #31/#32 and the shift cash tally #35/#36 (Slice 2.10, BD-76): API:L180-L185; PRD §7.
import { sql, type DB, type Kysely } from '@bvr/db';
import { runClassA, sanitizeFreeText, settleShift } from '@bvr/fsm';
import { DutyBodySchema, RiderIdParamsSchema, SettlementAckBodySchema, SettlementsQuerySchema, type SettlementAckResponse } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { ApiError } from '../plugins/errorHandler.js';
import { claimFor, type BridgeDeps } from '../bridge.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { bagsInHand, riderDuty } from '../staff/riderView.js';

const MIN_NOTE = 5; // PRD:L365

export function registerRiderRoutes(routes: Registry, deps: { db: Kysely<DB>; bridge: BridgeDeps; events: StaffEventSink }): void {
  const { db, bridge, events } = deps;

  routes.register(31, { handler: async () => {
    const all = (await sql<{ rider_id: string; name: string; active_bags: number; is_on_duty: boolean }>`
      SELECT s.id::text AS rider_id, s.name, ${bagsInHand()} AS active_bags, s.is_on_duty
        FROM staff_users s WHERE s.role = 'DELIVERY_BOY' AND s.is_active ORDER BY s.name, s.id`.execute(db)).rows;
    const chips = (on: boolean) => all.filter((r) => r.is_on_duty === on).map(({ rider_id, name, active_bags }) => ({ rider_id, name, active_bags }));
    return { on_duty: chips(true), off_duty: chips(false) };
  } });

  // #32: going off duty is always allowed and never touches the bags in hand (PRD:L356). A plain overwrite, so no key.
  routes.register(32, { handler: async (req) => {
    const { id } = RiderIdParamsSchema.parse(req.params);
    const { is_on_duty } = DutyBodySchema.parse(req.body);
    const staff = req.staff!;
    if (staff.role === 'DELIVERY_BOY' && staff.id.toLowerCase() !== id.toLowerCase()) throw new ApiError('FORBIDDEN_ROLE');
    await sql`UPDATE staff_users SET is_on_duty = ${is_on_duty}, duty_updated_at = now() WHERE id = ${id}::uuid AND role = 'DELIVERY_BOY' AND is_active`.execute(db);
    const duty = await riderDuty(db, id);
    if (!duty) throw new ApiError('NOT_FOUND');
    events.publish('RIDER_DUTY_UPDATED', duty);
    return duty;
  } });

  // #35: cash still with the riders. Doorstep UPI is shown beside it and never added (PRD:L364).
  routes.register(35, { handler: async (req) => {
    const { rider_id } = SettlementsQuerySchema.parse(req.query);
    const riders = (await sql<{ rider_id: string; name: string; pending: Array<{ order_id: string; display_code: string; amount_paise: number; collected_at: string }> | null; pg: number }>`
      SELECT s.id::text AS rider_id, s.name,
             (SELECT jsonb_agg(jsonb_build_object('order_id', l.order_id, 'display_code', o.display_code, 'amount_paise', l.amount_paise, 'collected_at', l.created_at) ORDER BY l.id)
                FROM cash_handover_ledger l JOIN orders o ON o.id = l.order_id
               WHERE l.rider_id = s.id AND l.status = 'PENDING_HANDOVER' AND l.shift_settlement_id IS NULL) AS pending,
             (SELECT COALESCE(sum(c.expected_paise), 0)::int FROM cod_settlements c JOIN delivery_assignments a ON a.order_id = c.order_id AND a.status <> 'REVOKED'
               WHERE a.rider_id = s.id AND c.status IN ('UPI_CONFIRMED', 'SETTLED_VIA_PG')
                 AND c.updated_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS pg
        FROM staff_users s
       WHERE s.role = 'DELIVERY_BOY' AND (${rider_id ?? null}::uuid IS NULL OR s.id = ${rider_id ?? null}::uuid)
         AND (s.is_active OR EXISTS (SELECT 1 FROM cash_handover_ledger l WHERE l.rider_id = s.id AND l.status = 'PENDING_HANDOVER'))
       ORDER BY s.name, s.id`.execute(db)).rows;
    return { riders: riders.map((r) => {
      const pending = (r.pending ?? []).map((p) => ({ ...p, collected_at: new Date(p.collected_at).toISOString() }));
      return { rider_id: r.rider_id, name: r.name, expected_paise: pending.reduce((n, p) => n + p.amount_paise, 0), pending_orders: pending, pg_upi_settled_paise: r.pg };
    }) };
  } });

  routes.register(36, { handler: async (req, reply) => {
    const b = SettlementAckBodySchema.parse(req.body);
    const staff = req.staff!;
    const note = b.discrepancy_note === undefined ? null : sanitizeFreeText(b.discrepancy_note).trim() || null;
    if (b.actual_collected_paise !== b.expected_paise && (note === null || note.length < MIN_NOTE)) throw new ApiError('DISCREPANCY_NOTE_REQUIRED');
    const res = await runClassA(db, bridge.ports, claimFor(req), async (tx) => {
      const s = await settleShift(tx, { riderId: b.rider_id, staffId: staff.id, staffRole: staff.role, expectedPaise: b.expected_paise, actualPaise: b.actual_collected_paise, note });
      return { code: 201, body: { settlement_id: s.settlementId, expected_paise: s.expectedPaise, actual_collected_paise: s.actualPaise, discrepancy_paise: s.discrepancyPaise, settled_count: s.settledCount } satisfies SettlementAckResponse };
    });
    return reply.code(res.code).send(res.body);
  } });
}
