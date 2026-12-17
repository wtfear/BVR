// The Slice 3 gate stays wired (BD-90 D6): one command, every step present and in order, part of
// verify:slice4, its servers stay on loopback, and the E2E suite stays out of the unit run.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { loopbackDbUrl } from '../verify-slice3.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const gate = read('tools/verify-slice3.mjs');

describe('pnpm verify:slice3', () => {
  it('is a package script and part of verify:slice4 (BD-124); CI runs its steps in parallel jobs (ci-jobs.test.mjs)', () => {
    expect(pkg.scripts['verify:slice3']).toBe('node tools/verify-slice3.mjs');
    expect(read('tools/verify-slice4.mjs')).toContain("['verify:slice3']");
  });

  it('runs verify:slice2, build:web, check:bundle-budget, the seed, then E2E, every step even after a failure', () => {
    const order = ["['verify:slice2'", "['build:web']", "['check:bundle-budget']", "['db:seed']", ": e2e, 'e2e'],"];
    const at = order.map((s) => gate.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(gate).toMatch(/for \(const \[name, fn\] of steps\)[\s\S]*catch \(e\)/);
    expect(gate).toContain('process.exitCode = failed ? 1 : 0;');
  });

  it('servers bind 127.0.0.1 on free ports, APP_ORIGIN is the preview origin, secrets are random', () => {
    for (const s of ["HOST: '127.0.0.1'", "'--host', '127.0.0.1'", '--strictPort', 'APP_ORIGIN: origin', 'randomBytes(32)']) expect(gate, s).toContain(s);
  });

  it('refuses a non-loopback database and applies BVR_PG_PORT (BD-20)', () => {
    expect(() => loopbackDbUrl('postgres://u:p@db.example.com:5432/x')).toThrow(/non-loopback/);
    expect(loopbackDbUrl('postgres://u:p@127.0.0.1:5432/x', '5433')).toBe('postgres://u:p@127.0.0.1:5433/x');
  });

  it('the E2E suite is not part of test:unit (only vitest.e2e.config.mjs collects it)', () => {
    expect(read('vitest.config.mjs')).not.toContain('tools/e2e');
    expect(read('vitest.e2e.config.mjs')).toContain("include: ['tools/e2e/**/*.e2e.test.mjs']");
  });
});
