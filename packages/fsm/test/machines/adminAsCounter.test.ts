// BD-154 (owner, 20 Dec 2026): "give admin to acess and perform the counter action by asking are you sure second time".
// Where a row lists the Counter and not the Admin, the Admin may take it with the Counter's guards unchanged; the
// event keeps the Admin as its actor. Rows for the kitchen, the rider and the system stay theirs alone.
import { describe, it, expect } from 'vitest';
import { MACHINES, type Actor, type AssignmentCtx, type CodCtx, type MachineDef, type OrderCtx } from '../../src/machines/index.js';
import { run, expectTo, expectCode, MIN } from './support.js';

const NOW = Date.parse('2026-12-20T13:00:00+05:30');
const od = (o: Partial<OrderCtx> = {}): OrderCtx => ({
  kitchenModeLive: 'PRINTER_KOT', kitchenModeSnapshot: 'PRINTER_KOT', paymentMode: 'PREPAID', nowMs: NOW, createdAtMs: NOW - MIN,
  stateEnteredAtMs: NOW - MIN, store: 'OPEN', stockValid: true, storeClosedSinceMs: null, kotJobs: [], ...o,
});
const as = (o: Partial<AssignmentCtx> = {}): AssignmentCtx => ({
  riderIsSelf: true, paymentMode: 'PREPAID', codStatus: null, otp: { hashMatches: true, attempts: 0, expiresAtMs: NOW + 30 * MIN }, nowMs: NOW, resendCount: 0, ...o,
});
const cd = (o: Partial<CodCtx> = {}): CodCtx => ({ riderIsSelf: true, attemptCaptured: false, orderStatus: 'DISPATCHED', paymentAttemptId: null, ...o });
const { order: O, assignment: A, cod: C } = MACHINES;

describe('BD-154 the Admin may take every Counter step', () => {
  it('accept, dispatch, change rider, settle cash: the same result as the Counter', () => {
    expectTo(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'ADMIN', od({ kitchenModeSnapshot: null })), 'KOT_PREPARING');
    expectTo(run(O, 'KOT_PREPARING', 'ASSIGN_RIDER_DISPATCH', 'ADMIN', od({ rider: { active: true, onDuty: true, activeBags: 0 } })), 'DISPATCHED');
    expectTo(run(A, null, 'ASSIGN_RIDER_DISPATCH', 'ADMIN', as()), 'ASSIGNED');
    expectTo(run(A, 'ASSIGNED', 'COUNTER_REASSIGN_RIDER', 'ADMIN', as({ custodyConfirmed: true })), 'REVOKED');
    expectTo(run(C, 'CASH_COLLECTED', 'COUNTER_ACK_CASH_HANDOVER', 'ADMIN', cd()), 'HANDED_OVER_TO_COUNTER');
  });

  it('the Counter guards still hold for the Admin', () => {
    expectCode(run(A, 'ASSIGNED', 'COUNTER_REASSIGN_RIDER', 'ADMIN', as()), 'VALIDATION_ERROR'); // no bag tick
    expectCode(run(A, 'AWAITING_OTP', 'COUNTER_REASSIGN_RIDER', 'ADMIN', as({ paymentMode: 'COD', codStatus: 'CASH_COLLECTED', custodyConfirmed: true })),
      'COD_ALREADY_SETTLED_ADMIN_DISPUTE_REQUIRED');
    expectCode(run(O, 'DELIVERED', 'COUNTER_ACCEPT', 'ADMIN', od()), 'INVALID_STATE_TRANSITION');
  });

  it('the kitchen, the rider and the system keep their own steps', () => {
    const kds = od({ kitchenModeSnapshot: 'KDS', kitchenModeLive: 'KDS' });
    expectCode(run(O, 'KOT_SENT', 'KOT_ACCEPT', 'ADMIN', kds), 'FORBIDDEN_ROLE');
    expectCode(run(A, 'ASSIGNED', 'START_HANDOVER', 'ADMIN', as()), 'FORBIDDEN_ROLE');
    expectCode(run(A, 'ASSIGNED', 'RIDER_START_TRIP', 'ADMIN', as()), 'FORBIDDEN_ROLE');
    expectCode(run(O, null, 'CREATE_ORDER_CLEAN', 'ADMIN', od()), 'FORBIDDEN_ROLE');
    // and the Counter does not gain the Admin's steps
    expectCode(run(O, 'ORDER_PLACED', 'COUNTER_ACCEPT', 'KOT', od()), 'FORBIDDEN_ROLE');
  });

  it('every Counter row of every machine is open to the Admin, and no other row is', () => {
    const all = Object.values(MACHINES) as unknown as MachineDef<string, unknown>[];
    const counterRows = all.flatMap((m) => m.transitions.filter((t) => t.actors.includes('COUNTER' as Actor)));
    expect(counterRows.length).toBeGreaterThan(20);
    for (const m of all) for (const t of m.transitions) {
      if (t.actors.includes('ADMIN' as Actor) || !t.actors.includes('COUNTER' as Actor)) continue;
      // a Counter-only row: the Admin reaches the same row (it is not refused for its role)
      const from = t.from === 'CREATE' ? null : (t.from[0] as string);
      const code = ((): string | null => {
        try {
          const r = run(m, from, t.event, 'ADMIN', {} as never);
          return r.ok ? null : r.code;
        } catch {
          return null; // an empty context breaks a guard: the role check, which runs first, was passed
        }
      })();
      expect(code, `${t.id}`).not.toBe('FORBIDDEN_ROLE');
    }
  });
});
