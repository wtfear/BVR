// Server entry and the 12 s drain (Slice 2.16, BD-87; C2:L474, C2 §7.1 L492-L500). One process runs the API and all five
// workers (BD-87 e). Start: config → API pool → schema check → pg-boss → app → workers → listen; any failure closes what
// already started. Drain on SIGTERM or SIGINT: 0 s readyz 503 → 0.1 s close the listener (SERVER_RESTART to SSE, WS 1001
// to ST-13, in-flight HTTP finishes) → 0.2 s boss.stop (graceful, 8 s) alongside it → close the pool → exit 0; a 12 s
// hard deadline exits 1 whatever is still running. Run: `pnpm dev:api` (mocks, from apps/api/.env).
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { createKysely, readMigrationFiles, sql, type DB, type Kysely } from '@bvr/db';
import type { PgBoss } from 'pg-boss';
import { buildApp } from './app.js';
import { ConfigError, loadConfig, type ApiConfig } from './config.js';
import { createBoss, ensureQueues } from './workers/boss.js';
import { startWaDispatch } from './workers/waDispatch.js';
import { startCfRecon } from './workers/cfRecon.js';
import { startCfRefund } from './workers/cfRefund.js';
import { startSlaTimers } from './workers/slaTimers.js';
import { startMaintenance } from './workers/maintenance.js';
import { createSentry, sentryTee } from './observability/sentry.js';

export const DRAIN_DEADLINE_MS = 12_000;
const LISTENER_CLOSE_AT_MS = 100;
const BOSS_STOP_AFTER_MS = 100;
const BOSS_STOP_TIMEOUT_MS = 8_000;

interface Migration { version: string; sha256: string }
export interface SchemaCheck { missing: string[]; changed: string[]; unknown: string[] }

/** BD-87 b: what this build ships against what the database has applied. */
export function checkSchema(files: readonly Migration[], ledger: readonly Migration[]): SchemaCheck {
  const applied = new Map(ledger.map((l) => [l.version, l.sha256]));
  const known = new Set(files.map((f) => f.version));
  return {
    missing: files.filter((f) => !applied.has(f.version)).map((f) => f.version),
    changed: files.filter((f) => applied.has(f.version) && applied.get(f.version) !== f.sha256).map((f) => f.version),
    unknown: ledger.filter((l) => !known.has(l.version)).map((l) => l.version),
  };
}

type App = Awaited<ReturnType<typeof buildApp>>;
export interface Server {
  app: App; port: number;
  /** Runs the drain once; later calls get the same promise. Resolves to the exit code. */
  shutdown(reason: string): Promise<number>;
  stopped(): { boss: boolean; pool: boolean; listening: boolean };
}
export interface StartOptions {
  config?: ApiConfig; env?: Record<string, string | undefined>;
  logStream?: { write(line: string): void }; hardDeadlineMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

export async function startServer(o: StartOptions = {}): Promise<Server> {
  const config = o.config ?? loadConfig(o.env ?? process.env);
  let shuttingDown = false;
  // BD-114: with SENTRY_DSN set, error and fatal log lines are also reported (scrubbed); every line still goes to the log.
  const sentry = config.SENTRY_DSN !== undefined ? createSentry({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV }) : undefined;
  const logStream = sentry !== undefined ? sentryTee(o.logStream ?? process.stdout, sentry) : o.logStream;
  const db: Kysely<DB> = createKysely<DB>('api', config.DATABASE_URL);
  let boss: PgBoss | undefined;
  let app: App | undefined;
  const state = { boss: false, pool: false };
  try {
    const ledger = (await sql<Migration>`SELECT version, sha256 FROM bvr_meta.schema_migrations`.execute(db)).rows;
    const schema = checkSchema(readMigrationFiles(), ledger);
    if (schema.missing.length > 0 || schema.changed.length > 0) {
      throw new Error(`database schema does not match this build: missing [${schema.missing.join(', ')}], changed [${schema.changed.join(', ')}]; run pnpm db:migrate`);
    }
    const b = createBoss(config.DATABASE_URL, (err) => { app?.log.error({ err: err.message }, 'pg-boss error'); });
    boss = b;
    await b.start();
    await ensureQueues(b);
    const a = await buildApp({ config, db, jobs: b, isShuttingDown: () => shuttingDown, ...(logStream ? { logStream } : {}) });
    app = a;
    if (schema.unknown.length > 0) a.log.warn({ unknown: schema.unknown }, 'database has migrations this build does not know (additive, BD-06)');
    await startWaDispatch(b, (id) => a.dispatchWa(id));
    await startCfRecon(b, (id) => a.reconcileAttempt(id));
    await startCfRefund(b, (job) => a.runRefundJob(job));
    await startSlaTimers(b, () => a.slaTick());
    await startMaintenance(b, a.maintenance);
    await a.listen({ host: config.HOST, port: config.PORT });
  } catch (err) {
    await app?.close().catch(() => undefined);
    await boss?.stop({ graceful: false, close: true }).catch(() => undefined);
    await db.destroy().catch(() => undefined);
    throw err;
  }
  const a = app, b = boss;
  a.log.info({ port: (a.server.address() as AddressInfo).port }, 'server started');

  let draining: Promise<number> | undefined;
  const deadlineMs = o.hardDeadlineMs ?? DRAIN_DEADLINE_MS;
  function shutdown(reason: string): Promise<number> {
    draining ??= (async () => {
      shuttingDown = true;
      a.log.info({ reason }, 'drain started');
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<number>((r) => {
        timer = setTimeout(() => { a.log.error({ reason, deadline_ms: deadlineMs }, 'drain deadline reached'); r(1); }, deadlineMs);
      });
      const work = (async () => {
        await sleep(LISTENER_CLOSE_AT_MS);
        const http = a.close();
        await sleep(BOSS_STOP_AFTER_MS);
        const jobs = b.stop({ graceful: true, timeout: BOSS_STOP_TIMEOUT_MS, close: true }).then(() => { state.boss = true; });
        const settled = await Promise.allSettled([http, jobs]);
        await db.destroy();
        state.pool = true;
        return settled.some((s) => s.status === 'rejected') ? 1 : 0;
      })().catch(() => 1);
      const code = await Promise.race([work, deadline]);
      clearTimeout(timer);
      a.log.info({ reason, code }, 'drain finished');
      await sentry?.flush(2000); // the reports of a crash go out before the process exits
      return code;
    })();
    return draining;
  }
  return { app: a, port: (a.server.address() as AddressInfo).port, shutdown, stopped: () => ({ ...state, listening: a.server.listening }) };
}

export interface ProcessHooks { shutdown(reason: string): Promise<number>; exit(code: number): void; fatal(err: unknown): void }

/** BD-87 c, d: both signals drain; an uncaught error is logged fatal, drains, and exits 1 however the drain went. */
export function installProcessHandlers(proc: { on(event: string, fn: (...a: unknown[]) => void): unknown }, h: ProcessHooks): void {
  for (const sig of ['SIGTERM', 'SIGINT']) proc.on(sig, () => { void h.shutdown(sig).then(h.exit, () => h.exit(1)); });
  for (const ev of ['uncaughtException', 'unhandledRejection']) {
    proc.on(ev, (err: unknown) => { h.fatal(err); void h.shutdown(ev).then(() => h.exit(1), () => h.exit(1)); });
  }
}

const describe = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : typeof err);
const stderrLine = (level: number, msg: string, extra: object = {}) => { process.stderr.write(`${JSON.stringify({ level, time: Date.now(), msg, ...extra })}\n`); };

async function main(): Promise<void> {
  let server: Server | undefined;
  installProcessHandlers(process, {
    shutdown: (why) => (server ? server.shutdown(why) : Promise.resolve(1)),
    exit: (code) => process.exit(code),
    // Name and message only: an error can carry request data (BD-87 d).
    fatal: (err) => { if (server) server.app.log.fatal({ err: describe(err) }, 'uncaught error'); else stderrLine(60, 'uncaught error', { err: describe(err) }); },
  });
  try {
    server = await startServer();
  } catch (err) {
    if (err instanceof ConfigError) stderrLine(60, 'bad configuration', { problems: err.problems });
    else stderrLine(60, 'start failed', { err: describe(err) });
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
