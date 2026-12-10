// Root Vitest config (Slice 0.8). Live-PG16 suites (`*.pg16.test.ts`) are excluded here and run
// via `pnpm test:pg16` from Slice 1.5 onwards.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'tools/test/**/*.test.mjs',
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.{ts,tsx}',
      'tools/mock-printer/test/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', 'tools/dag-fixtures/**', '**/*.pg16.test.ts'],
    passWithNoTests: false,
  },
});
