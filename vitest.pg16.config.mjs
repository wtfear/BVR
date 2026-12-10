// Live PostgreSQL 16 suites (`*.pg16.test.ts`, BD-31). Each test file creates and drops its own throwaway
// database through packages/db/test/support/pg16.ts, so files can run in parallel and never touch the dev DB.
// The root .env (git-ignored) supplies BVR_PG_PORT (BD-20); start the server first with `pnpm db:up`.
import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.pg16.test.ts', 'apps/*/test/**/*.pg16.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    passWithNoTests: false,
  },
});
