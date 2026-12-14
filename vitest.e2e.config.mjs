// Slice 3.6 (BD-90): Chromium E2E suite, run only by `pnpm verify:slice3` (it starts the servers and sets E2E_BASE_URL).
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'e2e',
    include: ['tools/e2e/**/*.e2e.test.mjs'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    passWithNoTests: false,
  },
});
