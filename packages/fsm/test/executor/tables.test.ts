// BD-49: the executor handles every SET field, CREATE and CASCADE the six C1 machine tables can emit. Read from
// the machine sources, so a new row with a new field fails here instead of at runtime (SET_UNHANDLED).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SET_FIELDS, EXEC_MACHINES } from '../../src/executor/index.js';
import { CREATE_EVENTS, PRE_CAS_SET } from '../../src/executor/execute.js';

const FILES: Record<string, string> = { checkout: 'checkout', payment: 'payment', order: 'order', assignment: 'assignment', cod: 'cod', refund: 'refund' };
const src = (f: string) => readFileSync(fileURLToPath(new URL(`../../src/machines/${f}.ts`, import.meta.url)), 'utf8');

describe('executor covers the machine tables', () => {
  it('every SET field of every machine has a handler', () => {
    for (const m of EXEC_MACHINES) {
      for (const [, field] of src(FILES[m] ?? m).matchAll(/kind: 'SET', field: '([^']+)'/g)) expect(SET_FIELDS).toContain(`${m}.${field}`);
    }
  });
  it('pre-CAS writes are a subset of the handled fields and never touch another table', () => {
    for (const f of PRE_CAS_SET) {
      expect(SET_FIELDS).toContain(f);
      expect(f.split('.').length).toBe(2);
    }
  });
  it('every CREATE target is supported and every CASCADE targets one of the six executor machines', () => {
    for (const m of EXEC_MACHINES) {
      const s = src(FILES[m] ?? m);
      for (const [, machine, state] of s.matchAll(/kind: 'CREATE', machine: '(\w+)', state: '(\w+)'/g)) expect(Object.keys(CREATE_EVENTS)).toContain(`${machine}.${state}`);
      for (const [, machine] of s.matchAll(/kind: 'CASCADE', machine: '(\w+)'/g)) expect(EXEC_MACHINES).toContain(machine);
    }
  });
  it('only the order Counter-cancel row can skip print jobs (the executor pre-locks KOT jobs for it alone)', () => {
    for (const m of EXEC_MACHINES) expect(src(FILES[m] ?? m).includes("kind: 'SKIP_PRINT_JOBS'")).toBe(m === 'order');
    expect(src('order').match(/kind: 'SKIP_PRINT_JOBS'/g)).toHaveLength(1);
  });
});
