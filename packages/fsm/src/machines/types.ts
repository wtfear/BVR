// Machine table types (Slice 1.9). A machine is data: transition rows citing their C1 line (or the BD that
// added them), plus pure guards and declarative effects. The gateway (Slice 1.10) runs the CAS, locks,
// idempotency and effects; nothing here touches I/O. Transport checks (JWT, HMAC, Turnstile, rate limits,
// idempotency keys, expected_version) are the gateway's/route's, not the guards'.
import type { ErrorCode, StaffRole } from '@bvr/contracts/types';

export type Actor = StaffRole | 'CUSTOMER' | 'SYSTEM' | 'SCHEDULER' | 'CASHFREE' | 'META' | 'PRINT_HUB' | 'PRINT_AGENT' | 'CLOCK';

/** ok, a refusal with an API error code, or a documented non-error refusal (no transition, 2xx body). */
export type GuardResult =
  | { ok: true }
  | { ok: false; code: ErrorCode; detail?: string }
  | { ok: false; noop: 'UPI_REQUIRED_FIRST_ORDER' };

export const OK: GuardResult = { ok: true };
export const fail = (code: ErrorCode, detail?: string): GuardResult => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

/** Declarative side effects, executed by the gateway in the same txn (or enqueued, for external calls). */
export type Effect =
  | { kind: 'CASCADE'; machine: MachineName; event: string; note?: string }
  | { kind: 'CREATE'; machine: MachineName; state: string; note?: string }
  | { kind: 'REFUND_DUE'; reason: string }
  | { kind: 'SET_REFUND_ELIGIBILITY'; value: 'AUTO_DUE' | 'ADMIN_DISCRETION' }
  | { kind: 'CASH_LEDGER'; status: 'PENDING_HANDOVER' | 'ACKNOWLEDGED' | 'DISPUTED'; note?: string }
  | { kind: 'ENQUEUE_WA'; message: 'WA1A' | 'WA1B' | 'WA2_REFUND' | 'WA2_NEUTRAL' | 'WA3' | 'WA4' | 'BOY_WA' | 'COD_OTP' }
  | { kind: 'ENQUEUE_PRINT'; printerRole: 'COUNTER_BILL' | 'KITCHEN_KOT'; jobType: 'ORDER_BILL' | 'REPRINT' | 'KOT_SLIP' | 'KOT_REPRINT' | 'KOT_CANCEL_SLIP' }
  | { kind: 'SKIP_PRINT_JOBS'; jobIds: readonly string[] }
  | { kind: 'EXTERNAL'; call: 'CF_CREATE_ORDER' | 'CF_TERMINATE' | 'CF_REFUND' | 'META_SEND' }
  | { kind: 'RESPOND'; code: ErrorCode }
  | { kind: 'SET'; field: string; value: 'now()' | 'true' | 'increment' | 'reset' | 'rotate' | string }
  | { kind: 'ALERT'; target: 'COUNTER' | 'ADMIN' | 'COUNTER_ADMIN' | 'KDS'; what: string }
  | { kind: 'COOKIE'; name: 'ngr_order_sess' | 'ngr_cust_sess' }
  | { kind: 'TIMER'; what: string };

export type MachineName = 'checkout' | 'payment' | 'order' | 'assignment' | 'cod' | 'refund' | 'notification' | 'printJob' | 'store';

export interface TransitionDef<S extends string, C> {
  /** Unique id: '<machine>.<EVENT>[.<variant>]'. */
  readonly id: string;
  /** Source row: 'C1:L<n>' or the BD entry that added the row. */
  readonly ref: string;
  /** Source states, or 'CREATE' for `[*]` rows. */
  readonly from: readonly S[] | 'CREATE';
  readonly event: string;
  readonly actors: readonly Actor[];
  /** Discriminator for rows sharing (from, event, actor): kitchen mode, outcome, payment mode. */
  readonly when?: (ctx: C, from: S | null) => boolean;
  /** Receives the actor for body-level role rules (BD-R24 INSTANT refunds are ADMIN-only). */
  readonly guard: (ctx: C, from: S | null, actor: Actor) => GuardResult;
  /** Every state this row can lead to, for conformance and exhaustiveness. */
  readonly toStates: readonly S[];
  /** Computes the target. Omitted when toStates has exactly one entry. */
  readonly to?: (ctx: C, from: S | null) => S;
  /** A second row created in the same machine (E5 reassign creates the new ASSIGNED row). */
  readonly creates?: S;
  readonly effects: (ctx: C, from: S | null) => readonly Effect[];
}

export interface MachineDef<S extends string, C> {
  readonly name: MachineName;
  readonly states: readonly S[];
  readonly terminal: readonly S[];
  readonly transitions: readonly TransitionDef<S, C>[];
  /** Machine-specific code when no row matches (e.g. ASSIGNMENT_REVOKED for a revoked rider). */
  readonly noRowCode?: (from: S | null, event: string, actor: Actor) => ErrorCode | undefined;
  /** SM8 states are evaluated, not stored (C1:L463): a row's target may fall outside its listed states. */
  readonly evaluated?: boolean;
}

export type Resolution<S extends string> =
  | { ok: true; def: TransitionDef<S, unknown>; to: S; effects: readonly Effect[] }
  | { ok: false; code: ErrorCode; detail?: string }
  | { ok: false; noop: 'UPI_REQUIRED_FIRST_ORDER' };

/**
 * Picks the row for (from, event, actor) and evaluates it. Order: no row for (from, event) → machine code or
 * INVALID_STATE_TRANSITION (C1:L297, BD-07d); actor not allowed → FORBIDDEN_ROLE; discriminators exclude
 * every row → INVALID_STATE_TRANSITION (e.g. KDS-only events on a PRINTER_KOT order); then the guard.
 * More than one matching row is a table bug and throws.
 */
/** BD-154 (owner, 20 Dec 2026): may this actor take a row with these actors? The Admin may take a Counter row. */
export const actorMayTake = (actors: readonly string[], actor: string): boolean =>
  actors.includes(actor) || (actor === 'ADMIN' && actors.includes('COUNTER'));

export function resolveTransition<S extends string, C>(
  m: MachineDef<S, C>, from: S | null, event: string, actor: Actor, ctx: C,
): Resolution<S> {
  const rows = m.transitions.filter((t) => t.event === event && (from === null ? t.from === 'CREATE' : t.from !== 'CREATE' && t.from.includes(from)));
  if (rows.length === 0) return { ok: false, code: m.noRowCode?.(from, event, actor) ?? 'INVALID_STATE_TRANSITION' };
  // BD-154 (owner, 20 Dec 2026): the Admin may take a Counter-only row, under the same guards (the Counter screen asks
  // the Admin "Are you sure?" a second time). A row that already names the Admin is chosen as before.
  const own = rows.filter((t) => t.actors.includes(actor));
  const byActor = own.length > 0 ? own : rows.filter((t) => actorMayTake(t.actors, actor));
  if (byActor.length === 0) return { ok: false, code: m.noRowCode?.(from, event, actor) ?? 'FORBIDDEN_ROLE' };
  const applicable = byActor.filter((t) => t.when === undefined || t.when(ctx, from));
  if (applicable.length === 0) return { ok: false, code: 'INVALID_STATE_TRANSITION' };
  if (applicable.length > 1) throw new Error(`ambiguous rows for ${m.name} ${String(from)} ${event} ${actor}: ${applicable.map((t) => t.id).join(', ')}`);
  const def = applicable[0] as TransitionDef<S, C>;
  const g = def.guard(ctx, from, actor);
  if (!g.ok) return g;
  const to = def.to ? def.to(ctx, from) : (def.toStates[0] as S);
  if (!m.evaluated && !def.toStates.includes(to)) throw new Error(`${def.id} computed ${to}, not in toStates`);
  return { ok: true, def: def as TransitionDef<S, unknown>, to, effects: def.effects(ctx, from) };
}

export const STORE_OPEN_FOR_CHECKOUT = ['OPEN', 'FORCE_OPEN'] as const;
