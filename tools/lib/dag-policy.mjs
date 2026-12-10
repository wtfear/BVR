// Single source of truth for the import DAG (C2:L212-223; blueprint 1.2). Consumed by
// eslint.config.mjs (deny-lists) and tools/test/dag-policy.test.mjs (package.json conformance).
//   contracts(zod only) <- db <- fsm <- api ;  web -> contracts only ;  mock-printer -> nothing
export const WORKSPACE_DEPS = {
  '@bvr/contracts': [],
  '@bvr/db': ['@bvr/contracts'],
  '@bvr/fsm': ['@bvr/contracts', '@bvr/db'],
  '@bvr/api': ['@bvr/contracts', '@bvr/db', '@bvr/fsm'],
  '@bvr/web': ['@bvr/contracts'],
  '@bvr/mock-printer': [],
};

/** Only these third-party runtime deps may ever appear in @bvr/contracts (C2:L184-185, L212). */
export const CONTRACTS_ALLOWED_RUNTIME = ['zod'];

const NODE_BUILTINS = ['node:*'];
const SERVER_LIBS = ['fastify', '@fastify/*', 'pg-boss', 'undici', 'lru-cache', 'argon2'];
const DB_LIBS = ['pg', 'kysely'];
const UI_LIBS = ['react', 'react-dom', 'react-dom/*', 'vite', 'dexie'];
const others = (keep) => Object.keys(WORKSPACE_DEPS).filter((n) => !keep.includes(n));

const fsmDeny = [...others(['@bvr/fsm', '@bvr/contracts', '@bvr/db']), ...SERVER_LIBS, ...UI_LIBS];

/** Per-area deny-lists. `dir` is repo-relative; later entries override earlier ones for nested dirs. */
export const DAG_DENY = [
  { dir: 'packages/contracts', deny: ['@bvr/*', ...DB_LIBS, ...SERVER_LIBS, ...UI_LIBS, ...NODE_BUILTINS], why: 'contracts may import zod only (C2:L212)' },
  { dir: 'packages/db', deny: [...others(['@bvr/db', '@bvr/contracts']), ...SERVER_LIBS, ...UI_LIBS], why: 'db may import contracts, kysely, pg only (C2:L212-223)' },
  { dir: 'packages/fsm', deny: fsmDeny, why: 'fsm must not import fastify/undici/pg-boss/lru-cache or UI (C2:L191-196)' },
  { dir: 'packages/fsm/src/pure', deny: [...fsmDeny, '@bvr/db', ...DB_LIBS], why: 'fsm/src/pure/** is persistence-free (blueprint 1.2)' },
  { dir: 'apps/api', deny: [...others(['@bvr/api', '@bvr/contracts', '@bvr/db', '@bvr/fsm']), ...UI_LIBS], why: 'api must not import web or UI libs' },
  { dir: 'apps/web/src', deny: [...others(['@bvr/web', '@bvr/contracts']), ...DB_LIBS, ...SERVER_LIBS, ...NODE_BUILTINS], why: 'web imports @bvr/contracts only (C2:L212)' },
  { dir: 'tools/mock-printer', deny: ['@bvr/*'], why: 'mock-printer has no workspace imports' },
];
