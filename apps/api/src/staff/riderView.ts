// Riders: duty state for the Counter and the RIDER_DUTY_UPDATED event (API:L290; PRD §7.1), and what a rider sees of
// their own deliveries (#40, #41; BD-08.6). Both reads are keyed on the signed-in rider's id: no input can widen them.
import { sql, type DB, type Kysely } from '@bvr/db';
import { BAG_STATES, OTP_MAX_ATTEMPTS } from '@bvr/fsm';
import type { DutyResponse, RiderBag } from '@bvr/contracts';

/** Bags in hand of the staff row aliased `s`. */
export const bagsInHand = () =>
  sql<number>`(SELECT count(*)::int FROM delivery_assignments b WHERE b.rider_id = s.id AND b.status = ANY(${[...BAG_STATES]}::text[]))`;

export async function riderDuty(db: Kysely<DB>, riderId: string): Promise<DutyResponse | null> {
  const r = (await sql<{ id: string; is_on_duty: boolean; bags: number; at: Date }>`
    SELECT s.id::text AS id, s.is_on_duty, ${bagsInHand()} AS bags, COALESCE(s.duty_updated_at, s.created_at) AS at
      FROM staff_users s WHERE s.id = ${riderId}::uuid AND s.role = 'DELIVERY_BOY' AND s.is_active`.execute(db)).rows[0];
  return r ? { rider_id: r.id, is_on_duty: r.is_on_duty, active_bags: r.bags, duty_updated_at: r.at.toISOString() } : null;
}

/** #40: live bags, oldest first, and the cash still to hand over at the Counter (a DISPUTED row is the Admin's to settle). */
export async function riderBags(db: Kysely<DB>, riderId: string): Promise<{ assignments: RiderBag[]; cash_in_hand_paise: number }> {
  const rows = (await sql<Omit<RiderBag, 'assigned_at' | 'started_at' | 'otp_attempts_left' | 'customer'> & { at: Date; started: Date | null; tries: number; name: string; phone: string; address: Record<string, unknown>; note: string | null }>`
    SELECT a.id::text AS assignment_id, o.id::text AS order_id, o.display_code, o.area_tag, a.status, a.version, a.created_at AS at, a.started_at AS started, o.payment_mode,
           CASE WHEN c.status IN ('UNCOLLECTED', 'UPI_QR_PENDING') THEN c.expected_paise ELSE 0 END AS collect_paise, c.status AS cod_status,
           CASE WHEN c.status = 'UPI_QR_PENDING' THEN c.payment_attempt_id::text END AS doorstep_attempt_id,
           a.otp_attempts AS tries, o.customer_name AS name, o.customer_phone_e164 AS phone, o.delivery_address_json AS address,
           o.special_instructions AS note
      FROM delivery_assignments a JOIN orders o ON o.id = a.order_id LEFT JOIN cod_settlements c ON c.order_id = o.id
     WHERE a.rider_id = ${riderId}::uuid AND a.status = ANY(${[...BAG_STATES]}::text[]) ORDER BY a.id`.execute(db)).rows;
  const cash = (await sql<{ n: number }>`SELECT COALESCE(sum(amount_paise), 0)::int AS n FROM cash_handover_ledger WHERE rider_id = ${riderId}::uuid AND status = 'PENDING_HANDOVER'`.execute(db)).rows[0]!.n;
  return {
    assignments: rows.map(({ at, started, tries, name, phone, address, note, ...r }) => ({
      ...r, assigned_at: at.toISOString(), started_at: started === null ? null : started.toISOString(), otp_attempts_left: Math.max(0, OTP_MAX_ATTEMPTS - tries), customer: { name, phone_e164: phone, address, note }, // BD-145
    })),
    cash_in_hand_paise: cash,
  };
}

/** #41: finished deliveries, newest first by assignment id (UUIDv7). The day is the IST day the bag was given to the rider. */
export async function riderHistory(db: Kysely<DB>, riderId: string, f: { dateIst?: string | undefined; before?: string | undefined; limit: number }) {
  const day = f.dateIst ?? null;
  const rows = (await sql<{ assignment_id: string; display_code: string; area_tag: string; status: string; payment_mode: string; cash_collected_paise: number; at: Date; done: Date }>`
    SELECT a.id::text AS assignment_id, o.display_code, o.area_tag, a.status, o.payment_mode, a.created_at AS at, a.updated_at AS done,
           COALESCE((SELECT sum(l.amount_paise)::int FROM cash_handover_ledger l WHERE l.assignment_id = a.id), 0) AS cash_collected_paise
      FROM delivery_assignments a JOIN orders o ON o.id = a.order_id
     WHERE a.rider_id = ${riderId}::uuid AND a.status IN ('COMPLETED', 'COMPLETED_OVERRIDE', 'FAILED', 'REVOKED')
       AND (${day}::date IS NULL OR (a.created_at >= (${day}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
                                 AND a.created_at < (${day}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))
       AND (${f.before ?? null}::uuid IS NULL OR a.id < ${f.before ?? null}::uuid)
     ORDER BY a.id DESC LIMIT ${f.limit + 1}`.execute(db)).rows;
  const page = rows.slice(0, f.limit);
  const more = rows.length > f.limit;
  return {
    data: page.map(({ at, done, ...r }) => ({ ...r, assigned_at: at.toISOString(), finished_at: done.toISOString() })),
    pagination: { limit: f.limit, next_cursor: more ? page[page.length - 1]!.assignment_id : null, has_more: more },
  };
}
