// Slice 0.7 layer-3 check: every workspace package.json declares only DAG-permitted workspace deps,
// and @bvr/contracts has no runtime dependency except zod (C2:L184-185, L212).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTRACTS_ALLOWED_RUNTIME, DAG_DENY, WORKSPACE_DEPS } from '../lib/dag-policy.mjs';

const DIRS = {
  '@bvr/contracts': 'packages/contracts',
  '@bvr/db': 'packages/db',
  '@bvr/fsm': 'packages/fsm',
  '@bvr/api': 'apps/api',
  '@bvr/web': 'apps/web',
  '@bvr/mock-printer': 'tools/mock-printer',
};
const read = (dir) => JSON.parse(readFileSync(new URL(`../../${dir}/package.json`, import.meta.url), 'utf8'));
const workspaceDeps = (pkg) =>
  Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }).filter((n) => n.startsWith('@bvr/')).sort();

describe('import DAG policy', () => {
  it('covers exactly the six TS workspace packages', () => {
    expect(Object.keys(WORKSPACE_DEPS).sort()).toEqual(Object.keys(DIRS).sort());
  });

  it.each(Object.entries(DIRS))('%s declares only permitted workspace deps', (name, dir) => {
    const pkg = read(dir);
    expect(pkg.name).toBe(name);
    expect(workspaceDeps(pkg)).toEqual([...WORKSPACE_DEPS[name]].sort());
  });

  it('the declared graph is acyclic (topological order exists)', () => {
    const order = [];
    const visiting = new Set();
    const done = new Set();
    const visit = (n) => {
      if (done.has(n)) return;
      if (visiting.has(n)) throw new Error(`cycle at ${n}`);
      visiting.add(n);
      for (const d of WORKSPACE_DEPS[n]) visit(d);
      visiting.delete(n);
      done.add(n);
      order.push(n);
    };
    for (const n of Object.keys(WORKSPACE_DEPS)) visit(n);
    expect(order.indexOf('@bvr/contracts')).toBeLessThan(order.indexOf('@bvr/db'));
    expect(order.indexOf('@bvr/db')).toBeLessThan(order.indexOf('@bvr/fsm'));
    expect(order.indexOf('@bvr/fsm')).toBeLessThan(order.indexOf('@bvr/api'));
  });

  it('@bvr/contracts runtime deps are a subset of [zod]', () => {
    const deps = Object.keys(read('packages/contracts').dependencies ?? {});
    expect(deps.filter((d) => !CONTRACTS_ALLOWED_RUNTIME.includes(d))).toEqual([]);
  });

  it('fsm/src/pure deny-list is a strict superset of the fsm deny-list plus the DB layer', () => {
    const fsm = DAG_DENY.find((e) => e.dir === 'packages/fsm').deny;
    const pure = DAG_DENY.find((e) => e.dir === 'packages/fsm/src/pure').deny;
    for (const d of [...fsm, '@bvr/db', 'pg', 'kysely']) expect(pure).toContain(d);
  });

  it('web deny-list blocks every server-side workspace package', () => {
    const web = DAG_DENY.find((e) => e.dir === 'apps/web/src').deny;
    for (const d of ['@bvr/db', '@bvr/fsm', '@bvr/api', 'pg', 'fastify']) expect(web).toContain(d);
  });
});
