// BD-07b extended lock ranks (C2 §5.2 L237-253). Every lock a gateway transaction takes is declared to a
// LockTracker first, which throws on a descending rank or a descending key within a table, so a 40P01
// deadlock recipe fails loudly in tests instead of intermittently in production. Rows already held can be
// touched again at any time (CAS after lock, completing an idempotency row). The bvr:event_seq advisory lock
// (rank 9, BD-07a) is the last lock: after it only already-held rows may be touched.

export const LOCK_RANK = {
  idempotency_keys: 0,
  checkout_sessions: 1,
  cod_verification_otps: 1.5, // 1b: the session's newest COD OTP, locked right after its session (BD-49(m)(1), owner 2026-12-11)
  orders: 2,
  print_jobs: 2.5, // 2b: UPDATE with the parent order already held
  coupons: 2.7, // 2c (BD-159, owner 2026-12-21): the coupon row, locked under its checkout session when a use is reserved
  payment_attempts: 3,
  delivery_assignments: 4,
  cod_settlements: 5,
  cash_handover_ledger: 5.5, // 5b
  refund_ledger: 6,
  customers: 7,
  display_code_sequences: 7,
  store_settings: 7,
  store_schedules: 7,
  store_date_overrides: 7,
  store_manual_overrides: 7,
  staff_users: 7,
  notification_outbox: 8,
  event_seq: 9,
} as const;

export type LockTable = keyof typeof LOCK_RANK;

export class LockOrderError extends Error {
  override readonly name = 'LockOrderError';
}

export class LockTracker {
  #maxRank = -1;
  readonly #held = new Map<LockTable, Set<string>>();
  readonly #lastKey = new Map<LockTable, string>();

  /** Declare a lock before taking it. `keys` are row keys (PKs); omit for inserts and the advisory lock. */
  claim(table: LockTable, keys: readonly string[] = []): void {
    const norm = keys.map((k) => k.toLowerCase());
    const held = this.#held.get(table) ?? new Set<string>();
    const fresh = [...new Set(norm)].filter((k) => !held.has(k)); // duplicates in one call are harmless
    if (keys.length > 0 && fresh.length === 0) return; // re-touching rows we already hold
    const rank = LOCK_RANK[table];
    // event_seq has the top rank, so this also enforces BD-07a: nothing new is locked after it.
    if (rank < this.#maxRank) throw new LockOrderError(`${table} (rank ${rank}) after rank ${this.#maxRank} (BD-07b: ascending only; BD-07a: event_seq last)`);
    let last = this.#lastKey.get(table);
    for (const k of fresh) {
      if (last !== undefined && k <= last) throw new LockOrderError(`${table} key ${k} not above ${last} (BD-07b: ascending PK within a rank)`);
      last = k;
      held.add(k);
    }
    if (last !== undefined) this.#lastKey.set(table, last);
    this.#held.set(table, held);
    this.#maxRank = rank;
  }

  /**
   * BD-49: record rows this transaction just INSERTED as held. No other transaction can be waiting on a row
   * that did not exist, so no rank check applies; later CAS on the new row then passes claim(). Not allowed
   * after event_seq (BD-07a: events are the last step).
   */
  adopt(table: LockTable, keys: readonly string[]): void {
    if (this.#maxRank === LOCK_RANK.event_seq) throw new LockOrderError(`${table} insert after event_seq (BD-07a)`);
    const held = this.#held.get(table) ?? new Set<string>();
    for (const k of keys) held.add(k.toLowerCase());
    this.#held.set(table, held);
  }

  holds(table: LockTable): boolean {
    return table === 'event_seq' ? this.#maxRank === LOCK_RANK.event_seq : (this.#held.get(table)?.size ?? 0) > 0;
  }
}
