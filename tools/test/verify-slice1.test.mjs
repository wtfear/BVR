// The Slice 1 gate stays wired: one command, every step present, hooks call the gates, cleanup is narrow.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const gate = read('tools/verify-slice1.mjs');

describe('pnpm verify:slice1', () => {
  it('is a package script, and so are the cleanup and hook installer', () => {
    expect(pkg.scripts['verify:slice1']).toBe('node tools/verify-slice1.mjs');
    expect(pkg.scripts['db:test:clean']).toBe('node tools/clean-test-dbs.mjs');
    expect(pkg.scripts['hooks:install']).toBe('git config core.hooksPath .githooks');
  });

  it('runs every Slice 1 step: static gate, frozen checksums, PG16 reachability, live suites, codegen drift, leftover DBs, dev-DB ledger', () => {
    for (const s of ["pnpm('verify:slice0')", "pnpm('db:migrations:checksum')", "current_setting('server_version')", "pnpm('test:pg16')",
      "pnpm('db:codegen:check')", 'bvr\\\\_t\\\\_%', 'bvr_meta.schema_migrations']) expect(gate, s).toContain(s);
  });

  it('runs every step even after a failure and exits non-zero if any failed', () => {
    expect(gate).toMatch(/for \(const \[name, fn\] of steps\)[\s\S]*catch \(e\)/);
    expect(gate).toContain('process.exit(failed ? 1 : 0)');
  });

  it('only ever talks to a loopback database', () => {
    for (const f of ['tools/verify-slice1.mjs', 'tools/clean-test-dbs.mjs']) expect(read(f), f).toContain("refusing non-loopback database host");
  });

  it('git hooks: pre-commit runs verify:fast; pre-push runs verify:slice3 → verify:slice2 → verify:slice1 first (BD-89, BD-90 D6)', () => {
    expect(read('.githooks/pre-commit')).toMatch(/^#!\/bin\/sh[\s\S]*exec pnpm verify:fast\s*$/);
    expect(read('.githooks/pre-push')).toMatch(/^#!\/bin\/sh[\s\S]*exec pnpm verify:slice3\s*$/);
    expect(read('tools/verify-slice2.mjs')).toContain("['verify:slice1'");
  });

  it('pnpm bench:db exists, uses a throwaway bvr_t_ DB on loopback, drops it, and fails on a broken budget', () => {
    expect(pkg.scripts['bench:db']).toBe('tsc -b tsconfig.build.json && node tools/bench/db-bench.mjs');
    const b = read('tools/bench/db-bench.mjs');
    expect(b).toContain('refusing non-loopback database host');
    expect(b).toMatch(/const name = `bvr_t_\$\{randomUUID\(\)\.replaceAll\('-', ''\)\}`/);
    expect(b).toMatch(/finally \{[\s\S]*DROP DATABASE IF EXISTS \$\{name\} WITH \(FORCE\)/);
    expect(b).toContain("process.exit(over.length ? 1 : 0)");
    expect(gate).not.toContain('bench:db'); // timings are machine-dependent: never part of the pass/fail gate
  });

  it('db:test:clean can only match harness names (bvr_t_ + 32 hex), never the dev DB', () => {
    const re = /^bvr_t_[0-9a-f]{32}$/;
    expect(read('tools/clean-test-dbs.mjs')).toContain(re.source);
    expect(re.test('bvr_t_8e6864779f114affbf28aa7f2a4cba03')).toBe(true);
    for (const n of ['nagaraju_bvr', 'postgres', 'bvr_t_x', "bvr_t_8e6864779f114affbf28aa7f2a4cba03; DROP"]) expect(re.test(n), n).toBe(false);
  });
});
