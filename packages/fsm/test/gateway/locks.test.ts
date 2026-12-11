// BD-07b lock ranks (C2 §5.2 L237-253): ascending rank only; within one table, ascending key; the
// bvr:event_seq advisory lock (rank 9) is last and re-entrant (BD-07a). Re-touching a held row is free.
import { describe, it, expect } from 'vitest';
import { LockTracker, LockOrderError, LOCK_RANK } from '../../src/gateway/locks.js';

const A = '00000000-0000-7000-8000-00000000000a';
const B = '00000000-0000-7000-8000-00000000000b';
const C = '00000000-0000-7000-8000-00000000000c';

describe('LockTracker (BD-07b)', () => {
  it('rank table: 0 idem, 1 checkout, 1b COD OTP (BD-49(m)(1)), 2 orders, 2b print, 3 attempts, 4 assignments, 5 cod, 5b cash ledger, 6 refunds, 7 customers/store/staff, 8 outbox, 9 event_seq', () => {
    const order = ['idempotency_keys', 'checkout_sessions', 'cod_verification_otps', 'orders', 'print_jobs', 'payment_attempts', 'delivery_assignments',
      'cod_settlements', 'cash_handover_ledger', 'refund_ledger', 'customers', 'notification_outbox', 'event_seq'] as const;
    for (let i = 1; i < order.length; i++) expect(LOCK_RANK[order[i]!], order[i]).toBeGreaterThan(LOCK_RANK[order[i - 1]!]);
    for (const t of ['display_code_sequences', 'store_settings', 'store_schedules', 'store_date_overrides', 'store_manual_overrides', 'staff_users'] as const) {
      expect(LOCK_RANK[t], t).toBe(LOCK_RANK.customers);
    }
  });

  it('accepts the documented paths: webhook 1→3→6→8→9, doorstep 2→3→4→5→5b→9', () => {
    const w = new LockTracker();
    w.claim('idempotency_keys', ['k']); w.claim('checkout_sessions', [A]); w.claim('payment_attempts', [B]);
    w.claim('refund_ledger'); w.claim('notification_outbox'); w.claim('event_seq'); w.claim('event_seq');
    const d = new LockTracker();
    for (const t of ['orders', 'payment_attempts', 'delivery_assignments', 'cod_settlements', 'cash_handover_ledger', 'event_seq'] as const) d.claim(t, [A]);
  });

  it('BD-49(m)(1): the COD OTP row is locked after its session and before any order or attempt', () => {
    const ok = new LockTracker();
    ok.claim('checkout_sessions', [A]); ok.claim('cod_verification_otps', [B]); ok.claim('payment_attempts', [C]);
    const late = new LockTracker();
    late.claim('checkout_sessions', [A]); late.claim('payment_attempts', [B]);
    expect(() => late.claim('cod_verification_otps', [C])).toThrow(LockOrderError);
  });

  it('refuses a lower rank after a higher one (attempt before session = the 40P01 recipe)', () => {
    const t = new LockTracker();
    t.claim('payment_attempts', [A]);
    expect(() => t.claim('checkout_sessions', [B])).toThrow(LockOrderError);
    expect(() => t.claim('orders')).toThrow(LockOrderError);
  });

  it('within a table: keys ascending across calls and within one call', () => {
    const t = new LockTracker();
    t.claim('orders', [A, B]);
    expect(() => t.claim('orders', [A.replace('a', '9')])).toThrow(LockOrderError);
    t.claim('orders', [C]);
    expect(() => new LockTracker().claim('orders', [B, A])).toThrow(LockOrderError);
  });

  it('re-touching rows already held is allowed at any point (CAS after lock, completing an idempotency row)', () => {
    const t = new LockTracker();
    t.claim('idempotency_keys', ['k1']);
    t.claim('orders', [A, B]);
    t.claim('payment_attempts', [C]);
    t.claim('orders', [B]);
    t.claim('idempotency_keys', ['k1']);
    expect(() => t.claim('idempotency_keys', ['k2'])).toThrow(LockOrderError);
  });

  it('nothing may be locked after the event_seq advisory lock (BD-07a: it is the last lock)', () => {
    const t = new LockTracker();
    t.claim('orders', [A]);
    t.claim('event_seq');
    expect(() => t.claim('notification_outbox')).toThrow(LockOrderError);
    t.claim('orders', [A]); // already held: fine
  });

  it('the same key twice in one call is de-duplicated, not an ordering error', () => {
    const t = new LockTracker();
    t.claim('orders', [A, A, B]);
    expect(() => t.claim('orders', [C, C])).not.toThrow();
  });

  it('keys compare case-insensitively (PG uuid order = lowercase hex order)', () => {
    const t = new LockTracker();
    t.claim('orders', [A.toUpperCase()]);
    expect(() => t.claim('orders', [A])).not.toThrow();
    expect(() => t.claim('orders', ['00000000-0000-7000-8000-000000000001'])).toThrow(LockOrderError);
  });
});

describe('LockTracker.adopt (BD-49: rows this transaction inserted)', () => {
  it('a row inserted by this txn counts as held without a rank check, so later CAS on it is allowed', () => {
    const t = new LockTracker();
    t.claim('payment_attempts', ['b']);
    t.adopt('orders', ['new-order']);
    expect(t.holds('orders')).toBe(true);
    expect(() => t.claim('orders', ['new-order'])).not.toThrow();
    expect(() => t.claim('orders', ['other'])).toThrow(LockOrderError);
  });
  it('does not lower the rank ceiling or bypass BD-07a: nothing new after event_seq', () => {
    const t = new LockTracker();
    t.adopt('orders', ['o']);
    t.claim('customers', ['c']);
    expect(() => t.claim('delivery_assignments', ['d'])).toThrow(LockOrderError);
    t.claim('event_seq');
    expect(() => t.adopt('orders', ['o2'])).toThrow(LockOrderError);
  });
});
