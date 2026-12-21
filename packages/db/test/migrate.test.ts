// Slice 1.3 — migration runner rules that need no database (BD-R06, BD-32, CLAUDE.md §5).
// Live behaviour (transactions, concurrency, role guard) is in migrate.pg16.test.ts.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles, planMigrations, MIGRATIONS_DIR, type LedgerRow } from '../src/migrate.js';
import { poolConfig } from '../src/pools.js';

const tmp = (): string => mkdtempSync(path.join(tmpdir(), 'bvr-mig-'));
const sha = (c: string): string => c.repeat(64);

describe('readMigrationFiles', () => {
  it('reads the real migrations in order; frozen 0001-0004 verified against CHECKSUMS (BD-32)', () => {
    const files = readMigrationFiles(MIGRATIONS_DIR);
    expect(files.map((f) => f.version)).toEqual([
      '0001_init_v2', '0002_stage4b_deltas', '0003_prd_deltas', '0004_dual_printer_kot_mode',
      '0005_bvr_import_keys_and_settings',
      '0006_bvr_integrity_hardening',
      '0007_bvr_fk_indexes_and_stats_checks',
      '0008_bvr_staff_auth_v2',
      '0009_bvr_assignment_started_at',
      '0010_bvr_checkout_gst_mode',
      '0011_bvr_coupons',
      '0012_bvr_dish_offers',
    ]);
    for (const f of files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('refuses a frozen file whose bytes no longer match CHECKSUMS', () => {
    const d = tmp();
    const src = fileURLToPath(MIGRATIONS_DIR);
    for (const f of ['0001_init_v2.sql', 'CHECKSUMS']) copyFileSync(path.join(src, f), path.join(d, f));
    // CHECKSUMS lists 0002-0004 too; copy them so only the tampered file differs.
    for (const f of ['0002_stage4b_deltas.sql', '0003_prd_deltas.sql', '0004_dual_printer_kot_mode.sql']) {
      copyFileSync(path.join(src, f), path.join(d, f));
    }
    writeFileSync(path.join(d, '0001_init_v2.sql'), readFileSync(path.join(d, '0001_init_v2.sql'), 'utf8') + '-- x\n');
    expect(() => readMigrationFiles(d)).toThrow(/0001_init_v2\.sql.*CHECKSUMS/);
  });
  it('refuses a frozen file listed in CHECKSUMS but missing', () => {
    const d = tmp();
    copyFileSync(path.join(fileURLToPath(MIGRATIONS_DIR), 'CHECKSUMS'), path.join(d, 'CHECKSUMS'));
    expect(() => readMigrationFiles(d)).toThrow(/missing/);
  });
  it('refuses badly named .sql files and duplicate numeric prefixes', () => {
    const a = tmp();
    writeFileSync(path.join(a, '5_x.sql'), 'select 1;');
    expect(() => readMigrationFiles(a)).toThrow(/name/);
    const b = tmp();
    writeFileSync(path.join(b, '0001_a.sql'), 'select 1;');
    writeFileSync(path.join(b, '0001_b.sql'), 'select 1;');
    expect(() => readMigrationFiles(b)).toThrow(/duplicate/);
  });
  it('refuses files with CR line endings or a transaction statement of their own', () => {
    const a = tmp();
    writeFileSync(path.join(a, '0001_a.sql'), 'select 1;\r\n');
    expect(() => readMigrationFiles(a)).toThrow(/CR/);
    const b = tmp();
    writeFileSync(path.join(b, '0001_a.sql'), 'BEGIN;\nselect 1;\nCOMMIT;\n');
    expect(() => readMigrationFiles(b)).toThrow(/transaction/);
  });
});

describe('planMigrations (pure)', () => {
  const files = [
    { version: '0001_a', sha256: sha('a'), sql: '' },
    { version: '0002_b', sha256: sha('b'), sql: '' },
    { version: '0003_c', sha256: sha('c'), sql: '' },
  ];
  const row = (version: string, s: string): LedgerRow => ({ version, sha256: s });

  it('returns everything for an empty ledger, in order', () => {
    expect(planMigrations(files, []).map((f) => f.version)).toEqual(['0001_a', '0002_b', '0003_c']);
  });
  it('returns only the tail when a prefix is applied; nothing when all are', () => {
    expect(planMigrations(files, [row('0001_a', sha('a'))]).map((f) => f.version)).toEqual(['0002_b', '0003_c']);
    expect(planMigrations(files, files.map((f) => row(f.version, f.sha256)))).toEqual([]);
  });
  it('refuses when an applied file changed (BD-R06)', () => {
    expect(() => planMigrations(files, [row('0001_a', sha('f'))])).toThrow(/0001_a.*changed/);
  });
  it('refuses when the database has a version the code does not know (DB ahead of code)', () => {
    expect(() => planMigrations(files, [row('0001_a', sha('a')), row('0009_z', sha('d'))])).toThrow(/0009_z.*unknown/);
  });
  it('stops at an explicit target version, inclusive (census baselines)', () => {
    expect(planMigrations(files, [], '0002_b').map((f) => f.version)).toEqual(['0001_a', '0002_b']);
    expect(planMigrations(files, [row('0001_a', sha('a')), row('0002_b', sha('b'))], '0002_b')).toEqual([]);
  });
  it('refuses an unknown target version', () => {
    expect(() => planMigrations(files, [], '0009_z')).toThrow(/target 0009_z.*unknown/);
  });
  it('refuses a pending file that sorts before an applied one (gap / out of order)', () => {
    expect(() => planMigrations(files, [row('0001_a', sha('a')), row('0003_c', sha('c'))])).toThrow(/0002_b.*out of order/);
  });
});

describe('poolConfig (C2 §3.2 L151-156, C2:L234)', () => {
  const url = 'postgres://u:p@127.0.0.1:5433/db';
  it('api pool: max 12, idle 30s, connect 3s, server timeouts mirrored', () => {
    expect(poolConfig('api', url)).toMatchObject({
      max: 12, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 3_000,
      statement_timeout: 8_000, lock_timeout: 3_000, idle_in_transaction_session_timeout: 10_000,
      application_name: 'bvr-api',
    });
  });
  it('boss pool: max 6, idle 30s, connect 5s', () => {
    expect(poolConfig('boss', url)).toMatchObject({ max: 6, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, application_name: 'bvr-boss' });
  });
  it('migrator pool: max 2, connect 5s; long DDL timeouts are set per transaction instead', () => {
    const c = poolConfig('migrator', url);
    expect(c).toMatchObject({ max: 2, connectionTimeoutMillis: 5_000, application_name: 'bvr-migrator' });
    expect(c.statement_timeout).toBeUndefined();
  });
  it('every pool returns DATE (oid 1082) as the raw YYYY-MM-DD string; other types keep pg defaults', () => {
    for (const kind of ['api', 'boss', 'migrator'] as const) {
      const parse = poolConfig(kind, url).types?.getTypeParser(1082, 'text') as (v: string) => unknown;
      expect(parse('2026-12-10')).toBe('2026-12-10');
      const ts = poolConfig(kind, url).types?.getTypeParser(1184, 'text') as (v: string) => unknown;
      expect(ts('2026-12-10 00:30:00+05:30')).toBeInstanceOf(Date);
    }
  });
  it('rejects a missing connection string', () => {
    expect(() => poolConfig('api', '')).toThrow(/connection string/);
  });
});
