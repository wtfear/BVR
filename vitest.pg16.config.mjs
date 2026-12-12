// Live PostgreSQL 16 suites (`*.pg16.test.ts`, BD-31). Each test file creates and drops its own throwaway
// database through packages/db/test/support/pg16.ts, so files can run in parallel and never touch the dev DB.
// The root .env (git-ignored) supplies BVR_PG_PORT (BD-20); start the server first with `pnpm db:up`.
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.pg16.test.ts', 'apps/*/test/**/*.pg16.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    passWithNoTests: false,
    // Some suites check a time limit (a login answers in < 2 s during a flood). One file per core starves them on a busy
    // 12-core PC; six costs about 15 s more. CI runners have fewer cores, so nothing changes there.
    maxWorkers: Math.max(1, Math.min(6, availableParallelism() - 1)),
  },
});
