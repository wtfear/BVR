// #15 in-memory code store (Slice 2.8b, BD-71 b): TTL, attempt cap, single use, replacement, binding, bound size.
import { describe, it, expect } from 'vitest';
import { secretKeys } from '@bvr/fsm';
import { createReauthStore, REAUTH_MAX_ATTEMPTS, REAUTH_TTL_MS } from '../src/customer/reauthStore.js';

const keys = secretKeys('v1:' + '07'.repeat(32));
const O1 = '019b0000-0000-7000-8000-000000000001', O2 = '019b0000-0000-7000-8000-000000000002';
const P = '+919876543210', Q = '+919876543211';
const other = (c: string) => String((Number(c) + 1) % 1e6).padStart(6, '0');
function store(maxEntries?: number) {
  const clock = { t: 1_000_000 };
  return { clock, s: createReauthStore({ keys, now: () => clock.t, ...(maxEntries ? { maxEntries } : {}) }) };
}
const kept = (s: ReturnType<typeof store>['s'], o = O1, p = P) => { const i = s.issue(o, p); i.keep(); return i.code; };

describe('reauth code store', () => {
  it('a kept code checks once; a code never kept does not check at all', () => {
    const { s } = store();
    const unkept = s.issue(O1, P).code;
    expect(s.check(O1, P, unkept)).toBe(false);
    const c = kept(s);
    expect(c).toMatch(/^\d{6}$/);
    expect(s.check(O1, P, c)).toBe(true);
    expect(s.check(O1, P, c)).toBe(false);
    expect(s.size()).toBe(0);
  });

  it('lives until 1 ms before the TTL and not at it', () => {
    const a = store(); const c1 = kept(a.s); a.clock.t += REAUTH_TTL_MS - 1; expect(a.s.check(O1, P, c1)).toBe(true);
    const b = store(); const c2 = kept(b.s); b.clock.t += REAUTH_TTL_MS; expect(b.s.check(O1, P, c2)).toBe(false);
  });

  it(`${REAUTH_MAX_ATTEMPTS} wrong codes burn it; 4 wrong then right still works`, () => {
    const a = store(); const c = kept(a.s);
    for (let i = 0; i < REAUTH_MAX_ATTEMPTS; i++) expect(a.s.check(O1, P, other(c))).toBe(false);
    expect(a.s.check(O1, P, c)).toBe(false);
    const b = store(); const d = kept(b.s);
    for (let i = 0; i < REAUTH_MAX_ATTEMPTS - 1; i++) b.s.check(O1, P, other(d));
    expect(b.s.check(O1, P, d)).toBe(true);
  });

  it('bound to order and phone; a newer code replaces the older', () => {
    const { s } = store();
    const c = kept(s, O1, P);
    expect(s.check(O2, P, c)).toBe(false);
    expect(s.check(O1, Q, c)).toBe(false);
    const n = kept(s, O1, P);
    if (n !== c) expect(s.check(O1, P, c)).toBe(false);
    expect(s.check(O1, P, n)).toBe(true);
    expect(s.check(O1, P, 'abcdef')).toBe(false);
  });

  it('stays bounded: expired entries go first, then the oldest', () => {
    const { s, clock } = store(3);
    kept(s, O1, '+919000000101'); kept(s, O1, '+919000000102');
    clock.t += REAUTH_TTL_MS; // both expired
    const live = kept(s, O1, '+919000000103');
    kept(s, O1, '+919000000104'); kept(s, O1, '+919000000105');
    expect(s.size()).toBe(3);
    const newest = kept(s, O1, '+919000000106'); // evicts ...103, the oldest live one
    expect(s.size()).toBe(3);
    expect(s.check(O1, '+919000000103', live)).toBe(false);
    expect(s.check(O1, '+919000000106', newest)).toBe(true);
  });
});
