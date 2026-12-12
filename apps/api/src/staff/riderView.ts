// A rider's duty state for the Counter and the RIDER_DUTY_UPDATED event (API:L290; PRD §7.1).
import { sql, type DB, type Kysely } from '@bvr/db';
import { BAG_STATES } from '@bvr/fsm';

export interface RiderDuty { rider_id: string; is_on_duty: boolean; active_bags: number; duty_updated_at: string }

/** Bags in hand of the staff row aliased `s`. */
export const bagsInHand = () =>
  sql<number>`(SELECT count(*)::int FROM delivery_assignments b WHERE b.rider_id = s.id AND b.status = ANY(${[...BAG_STATES]}::text[]))`;

export async function riderDuty(db: Kysely<DB>, riderId: string): Promise<RiderDuty | null> {
  const r = (await sql<{ id: string; is_on_duty: boolean; bags: number; at: Date }>`
    SELECT s.id::text AS id, s.is_on_duty, ${bagsInHand()} AS bags, COALESCE(s.duty_updated_at, s.created_at) AS at
      FROM staff_users s WHERE s.id = ${riderId}::uuid AND s.role = 'DELIVERY_BOY' AND s.is_active`.execute(db)).rows[0];
  return r ? { rider_id: r.id, is_on_duty: r.is_on_duty, active_bags: r.bags, duty_updated_at: r.at.toISOString() } : null;
}
