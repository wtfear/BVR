// cf-recon (C2 §7.1 L497; C1:L225-L232; Invariant 2; Slice 2.7, BD-69). Each job re-reads the attempt, asks
// Cashfree for the order and acts only on an answer it understood:
//   INITIATED (an ambiguous create, BD-44d): Cashfree has the order → CF_SESSION_CREATED; 404 → CF_CREATE_ERROR.
//     Except a checkout order still ACTIVE before its expiry: nobody holds its payment session yet, and PENDING would
//     make #8 refuse the customer until it expires, so it stays INITIATED for #8 to resume (BD-73).
//     A doorstep order nobody has shown a QR for likewise stays INITIATED while ACTIVE (the rider's next tap resumes it),
//     and fails once Cashfree closed it, so that tap opens a new one (BD-77).
//   PENDING + PAID: the SUCCESS payment from GET …/payments → RECON_PAID (amount checked by the guard, Invariant 4).
//   PENDING / TERMINATION_PENDING + EXPIRED or TERMINATED, after the attempt's own expiry → ATTEMPT_EXPIRY_TIMER.
// Anything else changes nothing. A capture after termination arrives only as Cashfree's late webhook (C1:L233).
import { sql, type DB, type Kysely } from '@bvr/db';
import type { Command, ExecResult } from '@bvr/fsm';
import type { BridgeDeps } from '../bridge.js';
import type { CashfreePort, CfFailure } from '../adapters/cashfree.js';
import { railOf } from '../adapters/cashfree.js';
import { captureFacts, isDeterministicRefusal, runCommand } from '../checkout/capture.js';
import { WORKER_OPTIONS } from './boss.js';

export type ReconResult = 'TERMINAL' | 'UNKNOWN' | 'UNCHANGED' | 'PENDING' | 'FAILED' | 'CAPTURED' | 'EXPIRED' | 'REFUSED';
export interface ReconDeps { db: Kysely<DB>; bridge: BridgeDeps; cashfree: CashfreePort; now: () => number }

const OPEN = new Set(['INITIATED', 'PENDING', 'TERMINATION_PENDING']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createReconciler(d: ReconDeps): (attemptId: string) => Promise<ReconResult> {
  // RESPOND is an HTTP hint for a route (e.g. CF_CREATE_ERROR); only a refusal means nothing changed.
  const run = async (cmd: Command, ok: ReconResult): Promise<ReconResult> => {
    try {
      const r = (await runCommand(d.bridge, d.db, cmd)) as ExecResult;
      return r.refused ? 'REFUSED' : ok;
    } catch (e) {
      if (isDeterministicRefusal(e)) return 'REFUSED';
      throw e;
    }
  };
  return async (attemptId) => {
    if (!UUID_RE.test(attemptId)) return 'TERMINAL';
    const a = (await sql<{ status: string; gid: string; purpose: string; expired: boolean }>`
      SELECT status, purpose, gateway_order_id AS gid, expires_at <= now() AS expired FROM payment_attempts WHERE id = ${attemptId}::uuid`.execute(d.db)).rows[0];
    if (!a || !OPEN.has(a.status)) return 'TERMINAL';

    const g = await d.cashfree.getOrder(a.gid);
    if (a.status === 'INITIATED') {
      if (g.kind === 'ok' && g.value.status === 'ACTIVE' && a.purpose === 'CHECKOUT_PREPAID' && !a.expired) return 'UNCHANGED';
      if (g.kind === 'ok' && a.purpose === 'DOORSTEP_COD_UPI') {
        if (g.value.status === 'ACTIVE' || g.value.status === 'TERMINATION_REQUESTED') return 'UNCHANGED';
        if (g.value.status !== 'PAID') return run({ machine: 'payment', id: attemptId, event: 'CF_CREATE_ERROR', actor: 'SYSTEM', facts: { createErrorConfirmed: true } }, 'FAILED');
      }
      if (g.kind === 'ok') return run({ machine: 'payment', id: attemptId, event: 'CF_SESSION_CREATED', actor: 'SYSTEM' }, 'PENDING');
      if (g.kind === 'failed' && (g.value as CfFailure | undefined)?.status === 404) {
        return run({ machine: 'payment', id: attemptId, event: 'CF_CREATE_ERROR', actor: 'SYSTEM', facts: { createErrorConfirmed: true } }, 'FAILED');
      }
      return 'UNKNOWN';
    }
    if (g.kind !== 'ok') return 'UNKNOWN';

    if (g.value.status === 'PAID') {
      if (a.status !== 'PENDING') return 'UNCHANGED'; // late capture: Cashfree's webhook carries it (C1:L233)
      const p = await d.cashfree.getPayments(a.gid);
      if (p.kind !== 'ok') return 'UNKNOWN';
      const s = p.value.find((x) => x.status === 'SUCCESS');
      if (!s) return 'UNKNOWN';
      const rail = railOf(s.group);
      return run({
        machine: 'payment', id: attemptId, event: 'RECON_PAID', actor: 'SYSTEM', facts: await captureFacts(d.db, attemptId, d.now()),
        data: { webhook: { amountPaise: s.amountPaise, cfPaymentId: s.cfPaymentId, ...(s.bankReference ? { utr: s.bankReference } : {}), ...(rail ? { rail } : {}) } },
      }, 'CAPTURED');
    }
    if ((g.value.status === 'EXPIRED' || g.value.status === 'TERMINATED') && a.expired) {
      return run({ machine: 'payment', id: attemptId, event: 'ATTEMPT_EXPIRY_TIMER', actor: 'SCHEDULER', facts: { cfConfirmsNotPaid: true } }, 'EXPIRED');
    }
    return 'UNCHANGED';
  };
}

/** The slice of PgBoss this worker uses (pg-boss 12 `work(name, options, handler)`, the handler gets a job batch). */
export interface BossWorker {
  work(name: string, options: object, handler: (jobs: Array<{ data: unknown }>) => Promise<unknown>): Promise<string>;
}

/** Starts the cf-recon worker; a job whose data is malformed is dropped (nothing to reconcile). */
export async function startCfRecon(boss: BossWorker, reconcile: (attemptId: string) => Promise<ReconResult>): Promise<string> {
  return boss.work('cf-recon', WORKER_OPTIONS['cf-recon'], async (jobs) => {
    for (const j of jobs) {
      const id = (j.data as { attemptId?: unknown } | null)?.attemptId;
      if (typeof id === 'string') await reconcile(id);
    }
  });
}
