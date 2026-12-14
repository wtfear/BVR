// Slice 2 exit gate (SLICE_2_PLAN row `exit`, BD-89): the running app serves exactly the 86 manifest routes and every
// addendum row (BD-08), each through the registry (so with its row's roles, CSRF mode, idempotency class and rate
// tiers, G3), and nothing else under /api. Fastify cannot hold a route twice, so "served set = rows" plus "the
// registry registered every row" means no /api route bypasses the registry.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ADDENDUM_ROUTES, ROUTES } from '@bvr/contracts';
import { parseRateLimit, routePolicy } from '../src/registry.js';
import { devConfig, testApp, type TestApp } from './support/app.js';

let t: TestApp;
beforeAll(async () => {
  t = await testApp({ businessRoutes: true }); // NODE_ENV development: the dev rows A-24/A-25 are mounted
  await t.app.ready();
});
afterAll(async () => { await t.app.close(); });

/** Fastify's printRoutes tree → "METHOD /full/path" lines (HEAD, which Fastify adds to every GET, left out). */
export function servedRoutes(tree: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  for (const line of tree.split('\n')) {
    const m = /^((?:[│ ] {3})*)[├└]── (\S+)(?: \(([A-Z, ]+)\))?$/.exec(line.trimEnd());
    if (!m) continue;
    const depth = m[1]!.length / 4;
    stack.length = depth;
    const path = (stack[depth - 1] ?? '') + m[2]!;
    stack[depth] = path;
    for (const method of (m[3] ?? '').split(', ').filter((x) => x !== '' && x !== 'HEAD')) out.push(`${method} ${path}`);
  }
  return out.sort();
}

const rows = [...ROUTES.map((r) => `${r.method} ${r.path}`), ...ADDENDUM_ROUTES.map((a) => `${a.method} ${a.path}`)].sort();

describe('routes conformance (Slice 2 exit gate, BD-89)', () => {
  it('the tree parser reads nested paths and methods', () => {
    expect(servedRoutes('├── /api/a (GET, HEAD, POST)\n│   └── /:id (PATCH)\n│       └── /x (POST)\n└── /api/b (DELETE)'))
      .toEqual(['DELETE /api/b', 'GET /api/a', 'PATCH /api/a/:id', 'POST /api/a', 'POST /api/a/:id/x']);
  });

  it('serves exactly the manifest routes and addendum rows under /api, no more and no fewer', () => {
    const served = servedRoutes(t.app.printRoutes({ commonPrefix: false }));
    expect(new Set(rows).size, 'two rows share a method and path').toBe(rows.length);
    expect(served.filter((r) => r.split(' ')[1]!.startsWith('/api/'))).toEqual(rows);
    expect(served.filter((r) => !r.split(' ')[1]!.startsWith('/api/')), 'only the dev photo folder is outside /api').toEqual(['GET /dev-media/menu/:file']); // LocalMedia, development only (DX:L80)
  });

  it('in production the developer rows (A-24, A-25) and the dev photo folder are not served (CLAUDE.md §7, BD-08.10)', async () => {
    // the config object is built directly: loadConfig would refuse mocks in production, which is the point of it
    const prod = await testApp({ businessRoutes: true, config: { ...devConfig({ LOG_LEVEL: 'info' }), NODE_ENV: 'production' } });
    try {
      await prod.app.ready();
      const dev = new Set(ADDENDUM_ROUTES.filter((a) => a.path.startsWith('/api/dev/')).map((a) => `${a.method} ${a.path}`));
      expect(dev.size).toBe(2);
      expect(servedRoutes(prod.app.printRoutes({ commonPrefix: false }))).toEqual(rows.filter((r) => !dev.has(r)));
    } finally { await prod.app.close(); }
  });

  it('every row was registered through the registry (roles, CSRF, idempotency and rate tiers from its row)', () => {
    expect(t.app.bvrRoutes.registered()).toEqual(ROUTES.map((r) => r.n).sort((a, b) => a - b));
    expect(t.app.bvrRoutes.registeredAddendum()).toEqual(ADDENDUM_ROUTES.map((a) => a.id).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2))));
  });

  it('each row\'s policy matches the row: roles, idempotency class, CSRF mode by method, a rate cell that parses', () => {
    for (const r of ROUTES) {
      const p = routePolicy(r.n);
      expect([p.def.method, p.def.path, p.def.roles, p.def.idempotency], `#${r.n}`).toEqual([r.method, r.path, r.roles, r.idempotency]);
      expect(p.csrf, `#${r.n}`).toBe(r.method === 'GET' || [80, 81, 82].includes(r.n) ? 'NONE' : r.n === 63 ? 'MULTIPART' : 'JSON');
      expect(p.access, `#${r.n}`).toBe(r.roles.length === 0 ? 'PUBLIC' : /\|\s*Staff JWT/.test(r.auth) ? 'STAFF_OPTIONAL' : 'STAFF');
      expect(p.rate).toEqual(parseRateLimit(r.rateLimit));
    }
    for (const a of ADDENDUM_ROUTES) {
      const p = routePolicy(a.id);
      expect([p.def.method, p.def.path, p.def.roles, p.def.idempotency], a.id).toEqual([a.method, a.path, a.roles, a.idempotency]);
      expect(p.csrf, a.id).toBe(a.method === 'GET' ? 'NONE' : 'JSON');
    }
  });
});
