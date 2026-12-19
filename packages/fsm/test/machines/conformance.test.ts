// Every C1 machine table row (C1 §4.1-4.8, L170-L471) is mirrored by the machine tables: same source states,
// events, actors and target states, citing the row's line. Rows added by decisions cite the BD instead.
// Any (state, event) with no row is INVALID_STATE_TRANSITION (C1:L297, BD-07d) unless the machine maps it
// to a documented code.
import { describe, it, expect } from 'vitest';
import c1 from '../../../../docs/canonical/nagaraju_delivery_state_machines_v2_1_0.md?raw';
import { MACHINES, resolveTransition, type Actor, type MachineDef } from '../../src/machines/index.js';

const LINES = c1.replace(/\r\n/g, '\n').split('\n');
const SECTIONS: Record<string, readonly (keyof typeof MACHINES)[]> = {
  '### 4.1 ': ['checkout'], '### 4.2 ': ['payment'], '### 4.3 ': ['order'], '### 4.4 ': ['assignment'],
  '### 4.5 ': ['cod'], '### 4.6 ': ['refund'], '### 4.7 ': ['notification', 'printJob'], '### 4.8 ': ['store'],
};
const BD_REFS = new Set(['BD-02', 'BD-03', 'BD-R10', 'BD-139']);

const cells = (row: string): string[] => row.trim().replace(/^\|/, '').replace(/\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const ticks = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);
const ACTOR_WORDS: Record<string, Actor[]> = {
  Customer: ['CUSTOMER'], System: ['SYSTEM'], 'pg-boss': ['SCHEDULER'], Counter: ['COUNTER'], Admin: ['ADMIN'], Kitchen: ['KOT'],
  'Delivery Boy': ['DELIVERY_BOY'], Cashfree: ['CASHFREE'], Meta: ['META'], 'Print Hub': ['PRINT_HUB'], 'ST-13 Agent': ['PRINT_AGENT'],
  Clock: ['CLOCK'], Staff: ['COUNTER', 'ADMIN'],
};
function actorsOf(cell: string): Actor[] {
  return cell.split('/').flatMap((p) => {
    const word = p.replace(/\(.*?\)/g, '').replace(/`/g, '').trim();
    const a = ACTOR_WORDS[word];
    if (!a) throw new Error(`unknown actor phrase "${word}"`);
    return a;
  });
}

interface DocRow { line: number; machines: readonly (keyof typeof MACHINES)[]; from: string[]; events: string[]; actors: Actor[]; to: string[] }
function docRows(): DocRow[] {
  const out: DocRow[] = [];
  for (const [prefix, machines] of Object.entries(SECTIONS)) {
    const s = LINES.findIndex((l) => l.startsWith(prefix));
    const e = LINES.findIndex((l, i) => i > s && /^#{2,3} /.test(l) && !l.startsWith('####'));
    const states = new Set(machines.flatMap((m) => MACHINES[m].states as readonly string[]));
    LINES.slice(s, e).forEach((l, i) => {
      if (!/^\| `/.test(l)) return;
      const c = cells(l);
      const from = ticks(c[0] ?? '').flatMap((t) => (t === '[*]' ? ['CREATE'] : states.has(t) ? [t] : []));
      const events = ticks(c[1] ?? '').map((t) => t.replace(/ \(.*\)$/, '')).filter((t) => !/^E\d+b?$/.test(t));
      out.push({ line: s + i + 1, machines, from, events, actors: actorsOf(c[2] ?? ''), to: ticks(c[4] ?? '').filter((t) => states.has(t)) });
    });
  }
  return out;
}

const ALL = Object.values(MACHINES) as MachineDef<string, unknown>[];
const rows = docRows();

describe('C1 machine tables ↔ fsm machine tables', () => {
  it('found every table row (guards the parser): 90 rows across 8 sections', () => {
    expect(rows).toHaveLength(90);
  });
  it.each(rows.map((r) => [`C1:L${r.line} ${r.events.join('/')}`, r] as const))('%s', (_n, r) => {
    const defs = r.machines.flatMap((m) => (MACHINES[m] as MachineDef<string, unknown>).transitions).filter((t) => t.ref === `C1:L${r.line}`);
    expect(defs.length, 'no machine row cites this line').toBeGreaterThan(0);
    const uniq = (xs: string[]) => [...new Set(xs)].sort();
    expect(uniq(defs.flatMap((d) => (d.from === 'CREATE' ? ['CREATE'] : [...d.from]))), 'from').toEqual(uniq(r.from));
    expect(uniq(defs.map((d) => d.event)), 'events').toEqual(uniq(r.events));
    expect(uniq(defs.flatMap((d) => [...d.actors])), 'actors').toEqual(uniq(r.actors));
    if (r.to.length === 0) {
      // "(unchanged)": a self-loop on every source state.
      for (const d of defs) expect(d.from !== 'CREATE' && [...d.toStates].sort(), d.id).toEqual([...d.from as readonly string[]].sort());
    } else {
      expect(uniq(defs.flatMap((d) => [...d.toStates, ...(d.creates ? [d.creates] : [])])), 'to').toEqual(uniq(r.to));
    }
  });
  it('every machine row cites a real table row or an approved BD', () => {
    const lines = new Set(rows.map((r) => `C1:L${r.line}`));
    for (const m of ALL) for (const t of m.transitions) expect(lines.has(t.ref) || BD_REFS.has(t.ref), `${t.id} ${t.ref}`).toBe(true);
  });
  it('row ids are unique and every target is a state of its machine', () => {
    const ids = ALL.flatMap((m) => m.transitions.map((t) => t.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of ALL) for (const t of m.transitions) for (const s of t.toStates) expect(m.states, t.id).toContain(s);
  });
});

describe('forbidden transitions', () => {
  it('every (state, event) pair without a row is refused (INVALID_STATE_TRANSITION or the machine code)', () => {
    for (const m of ALL) {
      const events = [...new Set(m.transitions.map((t) => t.event))];
      for (const s of m.states) for (const e of events) {
        if (m.transitions.some((t) => t.event === e && t.from !== 'CREATE' && t.from.includes(s))) continue;
        for (const actor of new Set(m.transitions.filter((t) => t.event === e).flatMap((t) => t.actors))) {
          const r = resolveTransition(m, s, e, actor, {} as never);
          expect(r.ok, `${m.name} ${s} ${e}`).toBe(false);
          if (!r.ok && 'code' in r) expect(['INVALID_STATE_TRANSITION', m.noRowCode?.(s, e, actor)]).toContain(r.code);
        }
      }
    }
  });
  it('terminal states with no documented exit have zero outgoing rows (C1:L187 "Once LOCKED, zero further")', () => {
    const exits = (m: MachineDef<string, unknown>, s: string) => m.transitions.filter((t) => t.from !== 'CREATE' && t.from.includes(s)).map((t) => t.id);
    const { checkout, order, assignment, cod, refund, payment } = MACHINES as unknown as Record<string, MachineDef<string, unknown>>;
    for (const s of ['LOCKED', 'ABANDONED']) expect(exits(checkout!, s)).toEqual([]);
    for (const s of ['DELIVERED', 'COUNTER_REJECTED', 'CANCELLED_BY_COUNTER', 'DELIVERY_FAILED']) expect(exits(order!, s)).toEqual([]);
    for (const s of ['COMPLETED', 'COMPLETED_OVERRIDE', 'REVOKED', 'FAILED']) expect(exits(assignment!, s)).toEqual([]);
    for (const s of ['HANDED_OVER_TO_COUNTER', 'SETTLED_VIA_PG', 'VOIDED_ON_FAILURE']) expect(exits(cod!, s)).toEqual([]);
    for (const s of ['REFUND_CONFIRMED', 'MANUAL_DASHBOARD_CONFIRMED']) expect(exits(refund!, s)).toEqual([]);
    // SM2 "terminal" FAILED/USER_DROPPED/TERMINATED/EXPIRED still route a late capture (C1:L233); CAPTURED/LATE_CAPTURED never move.
    for (const s of ['CAPTURED', 'LATE_CAPTURED']) expect(exits(payment!, s)).toEqual([]);
    for (const s of ['FAILED', 'USER_DROPPED', 'TERMINATED', 'EXPIRED']) expect(exits(payment!, s)).toEqual(['payment.LATE_PAYMENT_SUCCESS_WEBHOOK']);
  });
  it('machine states equal the contracts enums (DB CHECK parity, Slice 1.7)', async () => {
    const e = await import('@bvr/contracts/types');
    expect([...MACHINES.checkout.states]).toEqual([...e.CHECKOUT_SESSION_STATUSES]);
    expect([...MACHINES.payment.states]).toEqual([...e.PAYMENT_ATTEMPT_STATUSES]);
    expect([...MACHINES.order.states]).toEqual([...e.ORDER_STATUSES]);
    expect([...MACHINES.assignment.states]).toEqual([...e.ASSIGNMENT_STATUSES]);
    expect([...MACHINES.cod.states]).toEqual([...e.COD_SETTLEMENT_STATUSES]);
    expect([...MACHINES.refund.states]).toEqual([...e.REFUND_STATUSES]);
    expect([...MACHINES.notification.states]).toEqual([...e.OUTBOX_STATUSES]);
    expect([...MACHINES.printJob.states]).toEqual([...e.PRINT_JOB_STATUSES]);
  });
});
