// Live PG16 suites for Stryker (needs pnpm db:up, BVR_PG_PORT): as vitest.pg16.config.mjs, with @bvr/* on sources.
import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { workspaceSources } from './vitest.node.mjs';

if (existsSync('.env')) process.loadEnvFile('.env');
export default defineConfig({
  resolve: { alias: workspaceSources },
  test: {
    // only the suites that drive the mutated files (all ~50 files time Stryker's first run out)
    include: ['admin-menu', 'checkout', 'customer', 'delivery', 'print-wss', 'slips', 'staff-orders', 'coupons', 'payment', 'festival', 'admin-store', 'dish-offers'].map((n) => `apps/api/test/${n}.pg16.test.ts`)
      .concat(['packages/fsm/test/**/flows.pg16.test.ts', 'packages/fsm/test/executor/redteam.pg16.test.ts']),
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
