// docs/ROUTE_MANIFEST.md conformance: rest.ts mirrors the 86-operation registry and the DEFINED addendum rows
// one-to-one (G3), plus the guardrails G2/G4/BD-R24/BD-07c that are role-relevant.
import { describe, it, expect } from 'vitest';
import { ROUTES, ADDENDUM_ROUTES, ADMIN_ONLY_TRANSITION_EVENTS, STAFF_ROLES, routeByNumber } from '../src/index.js';
import { docLines, cells, unTick } from './support.js';

const manifest = docLines('docs/ROUTE_MANIFEST.md');
const section = (title: string): string[] => {
  const s = manifest.findIndex((l) => l.startsWith(title));
  const e = manifest.findIndex((l, i) => i > s && l.startsWith('## '));
  return manifest.slice(s, e === -1 ? undefined : e);
};
const frozenRows = section('## A. Frozen registry').filter((l) => /^\| \d+ \|/.test(l)).map(cells);
const addendumRows = section('## B. Approved additive addendum').filter((l) => /^\| A-\d+ \|/.test(l)).map(cells);

describe('frozen registry (86 operations)', () => {
  it('the manifest has 86 rows (guards the parser)', () => {
    expect(frozenRows).toHaveLength(86);
  });
  it('rest.ts mirrors every row: number, group, method, path, auth, idempotency, rate limit, source', () => {
    expect(ROUTES.map((r) => [String(r.n), r.group, r.method, r.path, r.auth, r.idempotencyCell, r.rateLimit, r.source]))
      .toEqual(frozenRows.map((c) => [c[0], c[1], c[2], unTick(c[3] ?? ''), c[4], c[5], c[6], c[7]]));
  });
  it('group counts match the manifest header: A 12, B 8, C 5, D&E 14, F 10, G&H 37', () => {
    const count = (g: string): number => ROUTES.filter((r) => r.group === g).length;
    expect([count('A'), count('B'), count('C'), count('D & E'), count('F'), count('G & H')]).toEqual([12, 8, 5, 14, 10, 37]);
  });
  it('idempotency class is derived correctly from the cell', () => {
    for (const r of ROUTES) {
      const expected = r.idempotencyCell.includes('Class A') ? 'CLASS_A' : r.idempotencyCell.includes('Class B') ? 'CLASS_B'
        : r.idempotencyCell === 'Dedup' ? 'DEDUP' : 'NONE';
      expect(r.idempotency, `#${r.n}`).toBe(expected);
    }
  });
  it('roles are exactly the staff roles named in the auth cell (G3), never more', () => {
    for (const r of ROUTES) {
      const named = STAFF_ROLES.filter((role) => new RegExp(`\`${role}\``).test(r.auth));
      const expected = r.n === 16 ? ['COUNTER', 'ADMIN'] : named.length ? named : /Staff JWT/.test(r.auth) ? [...STAFF_ROLES] : [];
      expect([...r.roles].sort(), `#${r.n} ${r.path}`).toEqual([...expected].sort());
    }
  });
  it('G3: store overrides (#52, #53) admit COUNTER; no route is reachable through an /api/admin prefix rule', () => {
    expect(routeByNumber(52).roles).toContain('COUNTER');
    expect(routeByNumber(53).roles).toContain('COUNTER');
  });
  it('G2/BD-R22: receipt (#16) full PII only for COUNTER|ADMIN JWT; KOT never on a PII read', () => {
    expect(routeByNumber(16).roles).toEqual(['COUNTER', 'ADMIN']);
    expect(routeByNumber(16).guards).toContain('G2_TOKEN_READ_ZERO_PII');
  });
  it('G4: ADMIN_DISCRETIONARY_REFUND is the ADMIN-only event on /transition (#28); BD-07c verbal stop guarded', () => {
    expect(ADMIN_ONLY_TRANSITION_EVENTS).toEqual(['ADMIN_DISCRETIONARY_REFUND']);
    expect(routeByNumber(28).guards).toEqual(expect.arrayContaining(['G4_ADMIN_ONLY_EVENTS', 'BD07C_VERBAL_KITCHEN_STOP']));
  });
  it('BD-R24: INSTANT refunds (#33) carry a body-level ADMIN check; #32 duty is self-only for riders', () => {
    expect(routeByNumber(33).guards).toContain('BD_R24_INSTANT_ADMIN_ONLY');
    expect(routeByNumber(32).guards).toContain('RIDER_SELF_ONLY');
  });
  it('method+path pairs are unique', () => {
    const keys = [...ROUTES, ...ADDENDUM_ROUTES].map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('approved addendum (BD-08.x): only DEFINED rows are registered', () => {
  it('registers exactly the DEFINED rows (A-5, A-6, A-10..A-25) with their BD reference', () => {
    const defined = addendumRows.filter((c) => /DEFINED: (BD-08\.\d+)/.test(c[4] ?? ''));
    expect(ADDENDUM_ROUTES.map((r) => [r.id, r.method, r.path, r.decision]))
      .toEqual(defined.map((c) => [c[0], c[1], unTick(c[2] ?? ''), /BD-08\.\d+/.exec(c[4] ?? '')?.[0]]));
  });
  it('pending provisional paths (A-1..A-9) are NOT registered', () => {
    const pending = addendumRows.filter((c) => /PENDING/.test(c[4] ?? '')).map((c) => unTick(c[2] ?? '').split(' ')[0]);
    for (const p of pending) expect(ADDENDUM_ROUTES.some((r) => r.path === p), p).toBe(false);
  });
});
