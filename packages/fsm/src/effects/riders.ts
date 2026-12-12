// A rider as a new assignment sees them (C1:L293; PRD §7.1-7.2): active, on duty, below five bags.
import { sql } from '@bvr/db';
import { RIDER_BAG_CAP } from '../machines/order.js';
import { GatewayError } from '../gateway/errors.js';
import type { TxCtx } from '../gateway/transaction.js';
import { UUID_RE } from './common.js';

/** PRD:L348: the assignments that count as bags in hand. */
export const BAG_STATES = ['ASSIGNED', 'AWAITING_COD_SETTLEMENT', 'AWAITING_OTP', 'OTP_LOCKED', 'FAILURE_REQUESTED'] as const;

export interface RiderView { active: boolean; onDuty: boolean; activeBags: number }

/** Locks the rider's staff row (rank 7) so two assignments cannot both pass the bag cap. */
export async function lockRider(tx: TxCtx, riderId: string): Promise<RiderView | undefined> {
  if (!UUID_RE.test(riderId)) return undefined;
  tx.locks.claim('staff_users', [riderId]);
  const s = (await sql<{ role: string; is_active: boolean; is_on_duty: boolean }>`
    SELECT role, is_active, is_on_duty FROM staff_users WHERE id = ${riderId}::uuid FOR UPDATE`.execute(tx.trx)).rows[0];
  if (!s) return undefined;
  const bags = (await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM delivery_assignments WHERE rider_id = ${riderId}::uuid AND status = ANY(${[...BAG_STATES]}::text[])`.execute(tx.trx)).rows[0]?.n ?? 0;
  return { active: s.is_active && s.role === 'DELIVERY_BOY', onDuty: s.is_on_duty, activeBags: bags };
}

export function assertRiderFree(r: RiderView | undefined): void {
  if (!r?.active) throw new GatewayError('VALIDATION_ERROR', { detail: 'RIDER_NOT_ELIGIBLE' });
  if (!r.onDuty) throw new GatewayError('RIDER_OFF_DUTY');
  if (r.activeBags >= RIDER_BAG_CAP) throw new GatewayError('RIDER_BAG_CAP_REACHED');
}
