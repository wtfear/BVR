// Shared rules for effect writers (Slice 1.10b, BD-48).
// Lock discipline for inserts: inserting a brand-new row takes no rank (nobody can be waiting on a row that did
// not exist), but two concurrent inserts can still collide on a unique key. Every writer therefore requires the
// caller to hold the PARENT row's lock (e.g. orders for print_jobs), which serialises colliding inserts. Writers
// that lock or update existing rows claim their own rank through the tracker as usual.
import type { LockTable } from '../gateway/locks.js';
import type { TxCtx } from '../gateway/transaction.js';

/** A DB-22 cross-table rule or a writer precondition was broken: a programming error (500), never user input. */
export class InvariantViolation extends Error {
  override readonly name = 'InvariantViolation';
  constructor(readonly rule: string, detail?: string) {
    super(detail ? `${rule}: ${detail}` : rule);
  }
}

export function requireParentLock(tx: TxCtx, writer: string, ...anyOf: LockTable[]): void {
  if (!anyOf.some((t) => tx.locks.holds(t))) {
    throw new InvariantViolation('PARENT_LOCK_REQUIRED', `${writer} needs a lock on ${anyOf.join(' or ')} first`);
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const E164_IN = /^\+91[6-9]\d{9}$/;

/** 42300 → "423", 42350 → "423.50" (integer paise in, no float arithmetic). */
export function rupees(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError(`bad paise ${paise}`);
  const r = Math.trunc(paise / 100);
  const p = paise % 100;
  return p === 0 ? String(r) : `${r}.${String(p).padStart(2, '0')}`;
}
