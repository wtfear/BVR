// The Slice 2 exit gate stays wired (BD-89): one command, every step present, CI and the pre-push hook call it, and its
// AT-ledger and RT-register checks refuse what they must.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { atLedger, rtRegister, GATE_ATS, GATE_RTS } from '../verify-slice2.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const pkg = JSON.parse(read('package.json'));
const gate = read('tools/verify-slice2.mjs');

describe('pnpm verify:slice2', () => {
  it('is a package script; CI and the pre-push hook run it as the first step of verify:slice3 (Slice 3.6)', () => {
    expect(pkg.scripts['verify:slice2']).toBe('node tools/verify-slice2.mjs');
    expect(read('tools/verify-slice3.mjs')).toContain("run('pnpm', ['verify:slice2'");
    expect(read('.githooks/pre-push')).toMatch(/^#!\/bin\/sh[\s\S]*exec pnpm verify:slice3\s*$/);
    expect(read('.github/workflows/ci.yml')).toMatch(/^\s+- run: pnpm verify:slice3$/m);
  });

  it('runs verify:slice1 first, then routes conformance, the AT ledger, the RT register and the boot smoke', () => {
    for (const s of ["['verify:slice1'", 'routes-conformance.test.ts', 'atLedger(testFiles()', "rtRegister(readFileSync(rel('docs/RT_REGISTER.md')", ', smoke]']) expect(gate, s).toContain(s);
    expect(gate).toMatch(/for \(const \[name, fn\] of steps\)[\s\S]*catch \(e\)/);
    expect(gate).toContain('process.exitCode = failed ? 1 : 0;');
  });

  it('names the gate ATs and RT rows of SLICE_2_PLAN §6', () => {
    expect(GATE_ATS).toEqual(['AT-01', 'AT-02', 'AT-03', 'AT-07', 'AT-08', 'AT-11', 'AT-14']);
    expect(GATE_RTS).toEqual(['RT-01', 'RT-03', 'RT-04', 'RT-07', 'RT-08', 'RT-09', 'RT-11a', 'RT-11b', 'RT-14', 'RT-16', 'RT-18a', 'RT-18b', 'RT-19b', 'RT-19c']);
  });

  it('the smoke boots on loopback only, with random secrets, and is skipped with --no-dev-db', () => {
    expect(gate).toContain('refusing non-loopback database host');
    expect(gate).toMatch(/JWT_SECRET: randomBytes\(32\)/);
    expect(gate).toContain("if (noDevDb) return 'skipped (--no-dev-db)'");
  });

  it('AT ledger: an AT no test cites fails; "AT-011" or "AT-1" do not count as AT-01 or AT-11', () => {
    const src = { 'a.test.ts': 'AT-01 AT-02 AT-03 AT-07 AT-08 AT-11', 'b.test.ts': 'AT-014 AT-1' };
    expect(() => atLedger(Object.keys(src), (f) => src[f])).toThrow('no test cites AT-14');
    src['b.test.ts'] = 'AT-14 part 1';
    expect(atLedger(Object.keys(src), (f) => src[f])).toContain('AT-14:1');
  });

  it('RT register: PLANNED, PARTIAL with work outside Slices 3/4, a missing file or test fails; IMPLEMENTED with real citations passes', () => {
    const row = (id, test, status) => `| ${id} | c | s | \`apps/api/src/x.ts\` | ${test} | 2 | ${status} |`;
    const all = (status, test = '`x.pg16.test.ts`') => GATE_RTS.map((id) => row(id, test, status)).join('\n');
    const has = (p) => p === 'apps/api/src/x.ts';
    const tests = new Set(['x.pg16.test.ts']);
    expect(rtRegister(all('IMPLEMENTED (2.x)'), has, tests)).toBe('14 rows');
    expect(rtRegister(all('PARTIAL: server done; the rest is Slice 3'), has, tests)).toBe('14 rows');
    expect(() => rtRegister(all('PLANNED'), has, tests)).toThrow('RT-01: status');
    expect(() => rtRegister(all('PARTIAL: rest in Slice 2'), has, tests)).toThrow('RT-01: status');
    expect(() => rtRegister(all('IMPLEMENTED', '`gone.pg16.test.ts`'), has, tests)).toThrow('test gone.pg16.test.ts not found');
    expect(() => rtRegister(all('IMPLEMENTED'), () => false, tests)).toThrow('apps/api/src/x.ts does not exist');
    expect(() => rtRegister(all('IMPLEMENTED').replace('| RT-16 |', '| RT-99 |'), has, tests)).toThrow('RT-16: no row');
  });
});
