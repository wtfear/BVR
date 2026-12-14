// Migration runner (BD-R06): ledger bvr_meta.schema_migrations(version, sha256, applied_at), one transaction
// per file, own lock/statement timeouts, refuses changed hashes. Frozen files are also checked against
// CHECKSUMS (BD-32).
// Edge cases (Rule 4):
//  - Wrong role: run as postgres, default privileges (OPS:L70-75) never fire and app_runtime gets no grants,
//    so the runner refuses any role but app_migrator before touching anything.
//  - Two runners at once: every step takes pg_advisory_xact_lock and re-reads the ledger inside the same
//    transaction, so each file is applied exactly once.
//  - Crash mid-file: the file and its ledger row commit together, so a crash leaves the previous version.
//  - Search-path hijack: search_path is pinned to public for every migration transaction.
//  - pg_dump as app_backup must read the ledger too, so app_backup gets USAGE + SELECT on bvr_meta.
//  - The server (app_runtime) reads it at start-up and refuses a stale schema: USAGE + SELECT only (BD-87 b).
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

export const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
export const MIGRATOR_ROLE = 'app_migrator';
const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
const TX_STATEMENT = /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\s*;/im;
const LOCK_KEY = 'bvr:migrate';

export interface MigrationFile {
  readonly version: string;
  readonly sha256: string;
  readonly sql: string;
}
export interface LedgerRow {
  readonly version: string;
  readonly sha256: string;
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** Accepts a directory URL or a filesystem path. */
export function readMigrationFiles(dirIn: URL | string = MIGRATIONS_DIR): MigrationFile[] {
  const dir = typeof dirIn === 'string' ? pathToFileURL(dirIn.endsWith(path.sep) ? dirIn : dirIn + path.sep) : dirIn;
  const files: MigrationFile[] = [];
  const prefixes = new Set<string>();
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    const m = NAME.exec(name);
    if (!m) throw new Error(`bad migration file name: ${name} (expected NNNN_snake_case.sql)`);
    const prefix = m[1] as string;
    if (prefixes.has(prefix)) throw new Error(`duplicate migration prefix ${prefix}: ${name}`);
    prefixes.add(prefix);
    const bytes = readFileSync(new URL(name, dir));
    const text = bytes.toString('utf8');
    if (text.includes('\r')) throw new Error(`${name}: CR line endings are not allowed`);
    if (TX_STATEMENT.test(text)) throw new Error(`${name}: must not contain its own transaction statements`);
    files.push({ version: name.slice(0, -4), sha256: sha256(bytes), sql: text });
  }
  const sumsUrl = new URL('CHECKSUMS', dir);
  if (existsSync(sumsUrl)) {
    for (const line of readFileSync(sumsUrl, 'utf8').split('\n').filter(Boolean)) {
      const [sum, name] = line.split(/\s+/);
      const f = files.find((x) => `${x.version}.sql` === name);
      if (!f) throw new Error(`${name} listed in CHECKSUMS is missing`);
      if (f.sha256 !== sum) throw new Error(`${name} does not match CHECKSUMS (frozen migration edited?)`);
    }
  }
  return files;
}

/** Pure: which files still need applying. Throws on any inconsistency between code and database. */
export function planMigrations(files: readonly MigrationFile[], ledger: readonly LedgerRow[], target?: string): MigrationFile[] {
  if (target !== undefined && !files.some((f) => f.version === target)) {
    throw new Error(`target ${target} is unknown to this code`);
  }
  const byVersion = new Map(files.map((f) => [f.version, f]));
  for (const row of ledger) {
    const f = byVersion.get(row.version);
    if (!f) throw new Error(`database has migration ${row.version} that is unknown to this code (database ahead of code?)`);
    if (f.sha256 !== row.sha256) throw new Error(`migration ${row.version} changed after it was applied (ledger ${row.sha256.slice(0, 12)}…, file ${f.sha256.slice(0, 12)}…)`);
  }
  const applied = new Set(ledger.map((r) => r.version));
  const maxApplied = [...applied].sort().at(-1);
  const pending = files.filter((f) => !applied.has(f.version) && (target === undefined || f.version <= target));
  const early = maxApplied === undefined ? undefined : pending.find((f) => f.version < maxApplied);
  if (early) throw new Error(`migration ${early.version} is out of order: ${maxApplied} is already applied`);
  return pending;
}

export interface MigrateOptions {
  readonly connectionString: string;
  readonly dir?: URL | string;
  readonly log?: (line: string) => void;
  /** Apply up to and including this version (tests pin baselines with it). Default: all. */
  readonly target?: string;
}

async function lockedTx<T>(c: pg.Client, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN');
  try {
    // Waiting for another runner may take as long as its file; DDL lock waits stay short (5 s).
    await c.query("SET LOCAL lock_timeout = '120s'");
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [LOCK_KEY]);
    await c.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '120s'; SET LOCAL search_path = public");
    const out = await fn();
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

const LEDGER_DDL = `
CREATE SCHEMA IF NOT EXISTS bvr_meta;
CREATE TABLE IF NOT EXISTS bvr_meta.schema_migrations (
  version    TEXT PRIMARY KEY CHECK (version ~ '^[0-9]{4}_[a-z0-9_]+$'),
  sha256     TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON SCHEMA bvr_meta FROM PUBLIC;
GRANT USAGE ON SCHEMA bvr_meta TO app_backup;
GRANT SELECT ON bvr_meta.schema_migrations TO app_backup;
GRANT USAGE ON SCHEMA bvr_meta TO app_runtime;
GRANT SELECT ON bvr_meta.schema_migrations TO app_runtime;`;

export async function migrate(opts: MigrateOptions): Promise<{ applied: string[] }> {
  const files = readMigrationFiles(opts.dir ?? MIGRATIONS_DIR);
  const log = opts.log ?? (() => undefined);
  const c = new pg.Client({ connectionString: opts.connectionString, application_name: 'bvr-migrator', connectionTimeoutMillis: 5_000 });
  await c.connect();
  const applied: string[] = [];
  try {
    const who = (await c.query<{ u: string }>('SELECT current_user AS u')).rows[0]?.u;
    if (who !== MIGRATOR_ROLE) throw new Error(`migrate must run as ${MIGRATOR_ROLE} (connected as ${who ?? 'unknown'})`);
    await lockedTx(c, () => c.query(LEDGER_DDL));
    for (;;) {
      const done = await lockedTx(c, async () => {
        const ledger = (await c.query<LedgerRow>('SELECT version, sha256 FROM bvr_meta.schema_migrations ORDER BY version')).rows;
        const next = planMigrations(files, ledger, opts.target)[0];
        if (!next) return true;
        try {
          await c.query(next.sql);
        } catch (err) {
          throw new Error(`migration ${next.version} failed: ${(err as Error).message}`, { cause: err });
        }
        await c.query('INSERT INTO bvr_meta.schema_migrations (version, sha256) VALUES ($1, $2)', [next.version, next.sha256]);
        applied.push(next.version);
        log(`applied ${next.version}`);
        return false;
      });
      if (done) break;
    }
  } finally {
    await c.end();
  }
  return { applied };
}
