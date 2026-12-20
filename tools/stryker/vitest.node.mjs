// Node unit tests for Stryker: the workspace packages resolve to their TypeScript sources (normally to dist), so a
// mutant in packages/*/src is seen by the api tests that import it through @bvr/*.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

process.env.TZ = 'America/New_York'; // as vitest.config.mjs
const pkg = (p) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));
export const workspaceSources = [
  { find: /^@bvr\/contracts\/types$/, replacement: pkg('contracts/src/types.ts') },
  { find: /^@bvr\/contracts$/, replacement: pkg('contracts/src/index.ts') },
  { find: /^@bvr\/db$/, replacement: pkg('db/src/index.ts') },
  { find: /^@bvr\/fsm$/, replacement: pkg('fsm/src/index.ts') },
];

export default defineConfig({
  resolve: { alias: workspaceSources },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.pg16.test.ts'],
  },
});
