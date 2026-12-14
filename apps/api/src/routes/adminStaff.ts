// Staff #67-#70 (Slice 2.14b, BD-82, BD-84): API:L219; PRD:L359; BD-62, BD-64. People only: Admins and Delivery Boys. The
// Counter and the Kitchen are paired devices (A-16 to A-20). Anything that changes how a person signs in ends every
// session, half-finished sign-in and, when they leave, recovery code they have.
import { uuidv7 } from 'uuidv7';
import { inTx, sql, type DB, type Kysely, type Transaction } from '@bvr/db';
import { BAG_STATES } from '@bvr/fsm';
import { AdminIdParamsSchema, EmptyBodySchema, PERSON_ROLES, StaffCreateBodySchema, StaffPatchBodySchema, type StaffMember } from '@bvr/contracts';
import type { Registry } from '../registry.js';
import { isWeakPin, type StaffAuth } from '../plugins/auth.js';
import { ApiError } from '../plugins/errorHandler.js';
import { bumpAndRevoke, burnChallenges } from '../plugins/staffSessions.js';
import type { StaffEventSink } from '../realtime/staffEvents.js';
import { bagsInHand } from '../staff/riderView.js';
import { assign } from './adminSql.js';

const refuse = (field: string, reason: string) => new ApiError('VALIDATION_ERROR', { details: { fields: [field], reason } });
const PERSON = sql`s.role = ANY(${[...PERSON_ROLES]}::text[])`;
/** Bags to deliver or cash to hand over: both are found through the rider role, so it may not change under them. */
const OPEN_WORK = sql`(EXISTS (SELECT 1 FROM delivery_assignments b WHERE b.rider_id = s.id AND b.status = ANY(${[...BAG_STATES]}::text[]))
  OR EXISTS (SELECT 1 FROM cash_handover_ledger l WHERE l.rider_id = s.id AND l.status = 'PENDING_HANDOVER'))`;
/** Money already taken at the door: the Counter cannot move such a bag, only an Admin with a note (C1:L355-L356). */
const SETTLED = ['CASH_COLLECTED', 'UPI_CONFIRMED', 'SETTLED_VIA_PG'];

export function registerAdminStaffRoutes(routes: Registry, { db, auth, events, now }: { db: Kysely<DB>; auth: StaffAuth; events: StaffEventSink; now: () => number }): void {
  async function people(id?: string): Promise<StaffMember[]> {
    const r = await sql<Omit<StaffMember, 'created_at'> & { created_at: Date }>`
      SELECT s.id::text AS id, s.name, s.phone_e164, s.role, s.is_active, s.is_on_duty, ${bagsInHand()} AS active_bags, s.pin_changed_at IS NULL AS pin_change_required, s.created_at
        FROM staff_users s WHERE ${PERSON} ${id === undefined ? sql`` : sql`AND s.id = ${id}::uuid`} ORDER BY s.is_active DESC, s.name, s.id`.execute(db);
    return r.rows.map((p) => ({ ...p, created_at: p.created_at.toISOString() }));
  }
  const usable = (pin: string) => { if (isWeakPin(pin)) throw refuse('pin', 'WEAK_PIN'); return auth.hashNewPin(pin); };

  /**
   * Locks every active Admin and the person to change, then checks that the caller is still one of those Admins. Nobody
   * can remove or demote themselves, so two Admins acting on each other leave exactly one.
   */
  async function lock(trx: Transaction<DB>, callerId: string, id: string) {
    const rows = (await sql<{ id: string; role: string; is_active: boolean; phone_e164: string }>`
      SELECT s.id::text AS id, s.role, s.is_active, s.phone_e164 FROM staff_users s
       WHERE (s.role = 'ADMIN' AND s.is_active) OR (s.id = ${id}::uuid AND ${PERSON}) ORDER BY s.id FOR UPDATE`.execute(trx)).rows;
    if (!rows.some((r) => r.id === callerId && r.role === 'ADMIN' && r.is_active)) throw new ApiError('UNAUTHENTICATED');
    const p = rows.find((r) => r.id === id.toLowerCase());
    if (!p) throw new ApiError('NOT_FOUND');
    return p;
  }
  async function phoneFree<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) { if ((e as { code?: string }).code === '23505') throw refuse('phone', 'PHONE_IN_USE'); throw e; }
  }

  routes.register(67, { handler: async (_req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { staff: await people() };
  } });

  // #68: the phone of somebody who left brings the same person back, so their deliveries and cash history stay theirs.
  routes.register(68, { handler: async (req, reply) => {
    const b = StaffCreateBodySchema.parse(req.body);
    const pinHash = await usable(b.pin);
    const r = (await sql<{ id: string }>`
      INSERT INTO staff_users AS s (id, name, phone_e164, role, pin_hash, created_at) VALUES (${uuidv7()}::uuid, ${b.name}, ${b.phone}, ${b.role}, ${pinHash}, ${new Date(now())})
      ON CONFLICT (phone_e164) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, pin_hash = EXCLUDED.pin_hash, pin_changed_at = NULL, is_active = true, is_on_duty = false,
        token_version = s.token_version + 1
        WHERE NOT s.is_active AND ${PERSON} AND (s.role = EXCLUDED.role OR NOT ${OPEN_WORK})
      RETURNING s.id::text AS id`.execute(db)).rows[0];
    if (!r) {
      const left = (await sql`SELECT 1 FROM staff_users s WHERE s.phone_e164 = ${b.phone} AND NOT s.is_active AND ${PERSON}`.execute(db)).rows.length > 0;
      throw left ? refuse('role', 'RIDER_HAS_OPEN_WORK') : refuse('phone', 'PHONE_IN_USE');
    }
    req.log.info({ staff_id: req.staff!.id, target_id: r.id, role: b.role }, 'staff account added');
    return reply.code(201).send((await people(r.id))[0]);
  } });

  // #69: your own PIN is #24's, which asks for the old one.
  routes.register(69, { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    const b = StaffPatchBodySchema.parse(req.body);
    const pinHash = b.pin === undefined ? undefined : await usable(b.pin);
    const out = await phoneFree(() => inTx(db, async (trx) => {
      const p = await lock(trx, req.staff!.id, id);
      if (!p.is_active) throw new ApiError('NOT_FOUND');
      const newRole = b.role !== undefined && b.role !== p.role;
      if (p.id === req.staff!.id && (newRole || pinHash !== undefined)) throw refuse(newRole ? 'role' : 'pin', 'OWN_ACCOUNT');
      if (newRole && (await sql`SELECT 1 FROM staff_users s WHERE s.id = ${p.id}::uuid AND ${OPEN_WORK}`.execute(trx)).rows.length > 0) throw refuse('role', 'RIDER_HAS_OPEN_WORK');
      await sql`UPDATE staff_users SET ${assign({
        name: b.name, phone_e164: b.phone, role: b.role, pin_hash: pinHash, ...(pinHash === undefined ? {} : { pin_changed_at: null }), ...(newRole ? { is_on_duty: false } : {}),
      })} WHERE id = ${p.id}::uuid`.execute(trx);
      if (!newRole && pinHash === undefined && (b.phone === undefined || b.phone === p.phone_e164)) return null; // only the name
      return bumpAndRevoke(trx, p.id, now(), { between: async (t) => {
        await burnChallenges(t, p.id, now());
        if (newRole) await sql`DELETE FROM staff_recovery_codes WHERE staff_user_id = ${p.id}::uuid`.execute(t);
      } });
    }));
    if (out) auth.notifySessionsRevoked(out.id, out.token_version);
    req.log.info({ staff_id: req.staff!.id, target_id: id, changed: Object.keys(b), signed_out: out !== null }, 'staff account changed');
    return (await people(id))[0];
  } });

  // #70 (PRD:L359). A retry answers the same. The bags stay with the rider until the Counter or an Admin moves them.
  routes.register(70, { handler: async (req) => {
    const { id } = AdminIdParamsSchema.parse(req.params);
    EmptyBodySchema.parse(req.body);
    const out = await inTx(db, async (trx) => {
      const p = await lock(trx, req.staff!.id, id);
      if (p.id === req.staff!.id) throw new ApiError('VALIDATION_ERROR', { details: { reason: 'OWN_ACCOUNT' } });
      const s = (await sql<{ name: string; at: Date }>`UPDATE staff_users SET is_active = false, is_on_duty = false, duty_updated_at = now() WHERE id = ${p.id}::uuid RETURNING name, duty_updated_at AS at`.execute(trx)).rows[0]!;
      const bumped = await bumpAndRevoke(trx, p.id, now(), { activeOnly: false, between: async (t) => {
        await burnChallenges(t, p.id, now());
        await sql`DELETE FROM staff_recovery_codes WHERE staff_user_id = ${p.id}::uuid`.execute(t);
      } });
      const bags = (await sql<{ order_id: string; settled: boolean }>`
        SELECT a.order_id::text AS order_id, COALESCE(c.status = ANY(${SETTLED}::text[]), false) AS settled FROM delivery_assignments a LEFT JOIN cod_settlements c ON c.order_id = a.order_id
         WHERE a.rider_id = ${p.id}::uuid AND a.status = ANY(${[...BAG_STATES]}::text[]) ORDER BY a.id`.execute(trx)).rows;
      return { ...s, id: p.id, role: p.role, tokenVersion: bumped!.token_version, bags };
    });
    auth.notifySessionsRevoked(out.id, out.tokenVersion);
    const active_order_ids = out.bags.map((b) => b.order_id);
    if (out.role === 'DELIVERY_BOY') events.publish('RIDER_DUTY_UPDATED', { rider_id: out.id, is_on_duty: false, active_bags: out.bags.length, duty_updated_at: out.at.toISOString() });
    if (out.bags.length > 0) {
      events.publish('RIDER_DEACTIVATED_WITH_BAGS', { rider_id: out.id, rider_name: out.name, active_order_ids, requires_admin_dispute: out.bags.some((b) => b.settled) });
    }
    req.log.info({ staff_id: req.staff!.id, target_id: out.id, bags: out.bags.length }, 'staff account deactivated');
    return { deactivated: true, active_order_ids };
  } });
}
