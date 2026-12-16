// The Slice 4 exit gate stays wired (SLICE_4_PLAN 4.12, BD-124): one command, every production check present, CI runs
// it, a scanner that is missing fails instead of passing quietly, and no test is skipped behind its back.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ALLOWED_SKIPS, findSkips, scannerPlan, steps } from '../verify-slice4.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));

describe('pnpm verify:slice4', () => {
  it('is a package script that CI runs, and CI keeps the full-history secret scan and the installer test', () => {
    expect(pkg.scripts['verify:slice4']).toBe('node tools/verify-slice4.mjs');
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toMatch(/playwright install --with-deps chromium[\s\S]*- run: pnpm verify:slice4$/m);
    expect(ci).toMatch(/gitleaks" git --no-banner --redact --verbose --exit-code 1/);
    expect(ci).toContain('test-install-agent.ps1');
  });

  it('runs verify:slice3 and every production check the plan names; the image is built before it is scanned', () => {
    const ids = steps.map((s) => s.id);
    for (const id of ['skips', 'slice3', 'image', 'trivy', 'prod-db', 'caddy', 'host-scripts', 'agent-release', 'actionlint', 'gitleaks']) expect(ids, id).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.indexOf('image')).toBeLessThan(ids.indexOf('trivy'));
  });

  it('a skipped test anywhere is reported, unless it is on the short reasoned list', () => {
    const files = {
      'a.test.ts': "it.skip('x', () => {});\ndescribe.only('y', () => {});\nit.todo('z');",
      'b.test.ts': "it('the ones that skip things', () => {});\n// it.skip in prose\ntest.skipIf(process.env.CI)('q', () => {});",
      'c_test.go': 'func TestX(t *testing.T) {\n\tt.Skip("no")\n}',
    };
    expect(findSkips(Object.keys(files), (f) => files[f])).toEqual([
      'a.test.ts:1', 'a.test.ts:2', 'a.test.ts:3', 'b.test.ts:3', 'c_test.go:2',
    ]);
    for (const a of ALLOWED_SKIPS) expect(a.why.length, a.file).toBeGreaterThan(20);
  });

  it('a missing gitleaks fails the gate on a PC; in CI its own job (full history) runs it', () => {
    expect(scannerPlan({ found: true, ci: false })).toBe('run');
    expect(scannerPlan({ found: true, ci: true })).toBe('run');
    expect(scannerPlan({ found: false, ci: true })).toBe('ci-job');
    expect(() => scannerPlan({ found: false, ci: false })).toThrow(/gitleaks is not installed/);
  });
});
