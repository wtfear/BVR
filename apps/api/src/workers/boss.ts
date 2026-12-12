// pg-boss 12 wiring (C2 §7.1 L492-L500; BD-54). One PgBoss per process on the `boss` pool settings of
// @bvr/db (max 6, C2:L155; the C2:L234 session timeouts): pg-boss spreads its options into pg.Pool. It runs as
// app_runtime in the `pgboss` schema that init-db.sql pre-creates (README errata #1), so `createSchema` is off,
// and with LISTEN/NOTIFY off (the v12 default, set explicitly) it never opens a connection outside the pool.
import { PgBoss, type WorkOptions } from 'pg-boss';
import { poolConfig } from '@bvr/db';
import type { JobEnqueuer } from '@bvr/fsm';

export const BOSS_SCHEMA = 'pgboss';
export const QUEUE_NAMES = ['wa-dispatch', 'cf-recon', 'cf-refund', 'sla-timers', 'maintenance-sweep'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/**
 * C2's `teamSize` and `Poll` columns are pre-v10 pg-boss names; v12 calls them `localConcurrency` and
 * `pollingIntervalSeconds` (installed typings, WorkOptions). maintenance-sweep runs at 02:00 / 03:00 IST
 * (C2:L500), so its poll only bounds the start delay. Retry schedules are set per worker (2.7, 2.13, 2.15).
 */
export const WORKER_OPTIONS: Record<QueueName, Required<Pick<WorkOptions, 'localConcurrency' | 'pollingIntervalSeconds'>>> = {
  'wa-dispatch': { localConcurrency: 3, pollingIntervalSeconds: 2 },
  'cf-recon': { localConcurrency: 2, pollingIntervalSeconds: 5 },
  'cf-refund': { localConcurrency: 2, pollingIntervalSeconds: 5 },
  'sla-timers': { localConcurrency: 1, pollingIntervalSeconds: 15 },
  'maintenance-sweep': { localConcurrency: 1, pollingIntervalSeconds: 30 },
};

/**
 * Every C2 queue has a singleton key (`outbox:{id}`, `recon:{attemptId}:{step}`, `refund:{refundId}`,
 * `maint:{dateIst}`). Policy `stately` allows one queued and one active job per key, so a repeated send while
 * the first is still queued returns null (a no-op) and the same key never runs twice at once.
 */
const QUEUE_POLICY = 'stately';

/** The slice of PgBoss a worker uses (pg-boss 12 `work(name, options, handler)`, the handler gets a job batch). */
export interface BossWorker {
  work(name: string, options: object, handler: (jobs: Array<{ data: unknown }>) => Promise<unknown>): Promise<string>;
}

export function createBoss(connectionString: string, onError: (err: Error) => void): PgBoss {
  const boss = new PgBoss({
    ...poolConfig('boss', connectionString),
    schema: BOSS_SCHEMA,
    createSchema: false,
    useListenNotify: false,
  });
  // An EventEmitter 'error' without a listener throws and would crash the process.
  boss.on('error', onError);
  return boss;
}

export async function ensureQueues(boss: PgBoss): Promise<void> {
  const existing = new Set((await boss.getQueues()).map((q) => q.name));
  for (const name of QUEUE_NAMES) {
    if (!existing.has(name)) await boss.createQueue(name, { policy: QUEUE_POLICY });
  }
}

/** The fsm `JobEnqueuer` port (gateway/transaction.ts): `startAfter` is in seconds, as pg-boss reads a number. */
export function bossEnqueuer(boss: PgBoss): JobEnqueuer {
  return { send: (queue, data, opts) => boss.send(queue, data, opts) };
}
