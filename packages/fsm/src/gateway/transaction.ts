// runTransition (C2 §5.3 L258-296): one READ COMMITTED transaction (BD-37h) with a lock tracker and a
// post-commit effect buffer. Effects run STRICTLY after COMMIT, so a rolled-back transaction never leaks SSE
// frames, print pushes, cache evictions or jobs. Ports keep fsm free of fastify / pg-boss / lru-cache.
import { inTx, type DB, type Kysely, type Transaction, type TxOptions } from '@bvr/db';
import { LockTracker } from './locks.js';

export interface PostCommitEffects {
  events: Array<{ eventSeq: string; aggregate: string; aggregateId: string; orderId: string | null; toStatus: string; payload: unknown }>;
  invalidateCacheKeys: string[];
  bossJobs: Array<{ queue: string; data: Record<string, unknown>; opts?: { singletonKey?: string; startAfter?: number } }>;
  printJobId?: string;
}

export interface RealtimePublisher {
  emitEvents(events: PostCommitEffects['events']): void;
  pushPrintJob(printJobId: string): void;
}
export interface CacheInvalidator { del(key: string): void }
export interface JobEnqueuer {
  send(queue: string, data: Record<string, unknown>, opts?: { singletonKey?: string; startAfter?: number }): Promise<unknown>;
}
export interface GatewayPorts { rt: RealtimePublisher; cache: CacheInvalidator; jobs: JobEnqueuer }

export interface TxCtx {
  readonly trx: Transaction<DB>;
  readonly locks: LockTracker;
  readonly effects: PostCommitEffects;
}

export async function runTransition<T>(db: Kysely<DB>, ports: GatewayPorts, fn: (tx: TxCtx) => Promise<T>, opts?: TxOptions): Promise<T> {
  const effects: PostCommitEffects = { events: [], invalidateCacheKeys: [], bossJobs: [] };
  const result = await inTx(db, (trx) => fn({ trx, locks: new LockTracker(), effects }), opts);
  for (const key of effects.invalidateCacheKeys) ports.cache.del(key);
  if (effects.events.length > 0) ports.rt.emitEvents(effects.events);
  if (effects.printJobId) ports.rt.pushPrintJob(effects.printJobId);
  for (const job of effects.bossJobs) {
    // Best-effort fast path; the outbox reconciliation sweep guarantees durability if send fails (C2:L291-293).
    await ports.jobs.send(job.queue, job.data, job.opts).catch(() => undefined);
  }
  return result;
}
