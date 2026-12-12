// End-of-shift cash tally (#36; PRD §7.3; C1:L400 COUNTER_ACK_CASH_HANDOVER for every order of the shift).
// PRD:L368 locks the ledger rows first and then updates cod_settlements, which is rank 5b before rank 5. The locks here
// are taken in BD-07b order instead: orders (the event rows' foreign key reads them), COD settlements, cash rows.
// The answer is the same: only rows that are still pending under the lock are counted and closed (BD-76).
import { sql } from '@bvr/db';
import { uuidv7 } from 'uuidv7';
import type { StaffRole } from '@bvr/contracts/types';
import { casTransition, lockRows } from '../gateway/cas.js';
import { GatewayError } from '../gateway/errors.js';
import { appendEvent } from '../gateway/events.js';
import type { TxCtx } from '../gateway/transaction.js';
import { codMachine, type CodCtx } from '../machines/cod.js';
import { resolveTransition } from '../machines/types.js';
import { InvariantViolation } from './common.js';

export interface ShiftSettlementRequest {
  riderId: string;
  staffId: string;
  staffRole: StaffRole;
  expectedPaise: number;
  actualPaise: number;
  note: string | null;
}
export interface ShiftSettlement { settlementId: string; expectedPaise: number; actualPaise: number; discrepancyPaise: number; settledCount: number }

interface CashRow { id: string; order_id: string; amount_paise: number }
const pendingCash = (riderId: string) => sql<CashRow>`
  SELECT id::text AS id, order_id::text AS order_id, amount_paise FROM cash_handover_ledger
   WHERE rider_id = ${riderId}::uuid AND status = 'PENDING_HANDOVER' AND shift_settlement_id IS NULL ORDER BY id`;

export async function settleShift(tx: TxCtx, r: ShiftSettlementRequest): Promise<ShiftSettlement> {
  const found = (await pendingCash(r.riderId).execute(tx.trx)).rows;
  if (found.length === 0) throw new GatewayError('NOTHING_TO_SETTLE');
  const orderIds = found.map((x) => x.order_id).sort();
  await lockRows(tx, 'orders', orderIds);
  const cod = await lockRows(tx, 'cod_settlements', orderIds);
  const ids = found.map((x) => x.id);
  tx.locks.claim('cash_handover_ledger', ids);
  await sql`SELECT id FROM cash_handover_ledger WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`.execute(tx.trx);
  // read again under the locks: another Counter, an Admin dispute or a failed delivery may have closed some meanwhile
  const rows = (await pendingCash(r.riderId).execute(tx.trx)).rows.filter((x) => ids.includes(x.id));
  if (rows.length === 0) throw new GatewayError('NOTHING_TO_SETTLE');
  const sum = rows.reduce((n, x) => n + x.amount_paise, 0);
  if (sum !== r.expectedPaise) throw new GatewayError('SETTLEMENT_AMOUNT_CHANGED');

  const settlementId = uuidv7();
  await sql`INSERT INTO rider_shift_settlements (id, rider_id, counter_staff_id, expected_paise, actual_collected_paise, discrepancy_note)
            VALUES (${settlementId}::uuid, ${r.riderId}::uuid, ${r.staffId}::uuid, ${sum}, ${r.actualPaise}, ${r.note})`.execute(tx.trx);
  await sql`UPDATE cash_handover_ledger SET status = 'ACKNOWLEDGED', shift_settlement_id = ${settlementId}::uuid, acknowledged_by = ${r.staffId}::uuid, acknowledged_at = now()
             WHERE id = ANY(${rows.map((x) => x.id)}::uuid[])`.execute(tx.trx);
  const moved: Array<{ orderId: string; from: string; to: string; version: number }> = [];
  for (const orderId of rows.map((x) => x.order_id).sort()) {
    const c = cod.get(orderId);
    // API:L185 lets the Admin settle too; the C1 row names the Counter, whose act this is. The event keeps the real role.
    const t = c && resolveTransition(codMachine, c.status as 'CASH_COLLECTED', 'COUNTER_ACK_CASH_HANDOVER', 'COUNTER', {} as CodCtx);
    if (!c || !t || !t.ok) throw new InvariantViolation('CASH_WITHOUT_COLLECTION', `COD settlement is ${c?.status ?? 'missing'}`);
    const { version } = await casTransition(tx, { table: 'cod_settlements', id: orderId, expectedVersion: c.version, from: c.status, to: t.to });
    moved.push({ orderId, from: c.status, to: t.to, version });
  }
  for (const m of moved) {
    await appendEvent(tx, { aggregate: 'cod', aggregateId: m.orderId, orderId: m.orderId, fromStatus: m.from, toStatus: m.to, actorRole: r.staffRole, actorId: r.staffId,
      metadata: { event: 'COUNTER_ACK_CASH_HANDOVER', version: m.version } });
  }
  // the amounts and the note are in rider_shift_settlements, which app_runtime cannot change (0006)
  await appendEvent(tx, { aggregate: 'shift_settlement', aggregateId: settlementId, orderId: null, fromStatus: null, toStatus: 'SETTLED', actorRole: r.staffRole, actorId: r.staffId,
    metadata: { event: 'SHIFT_SETTLEMENT' } });
  return { settlementId, expectedPaise: sum, actualPaise: r.actualPaise, discrepancyPaise: r.actualPaise - sum, settledCount: rows.length };
}
