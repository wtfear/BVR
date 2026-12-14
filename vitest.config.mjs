// Root Vitest config (Slice 0.8). Live-PG16 suites (`*.pg16.test.ts`) are excluded here and run
// via `pnpm test:pg16` from Slice 1.5 onwards. Slice 3.1 (BD-90): the apps/web suite (jsdom) is a second project.
import { defineConfig } from 'vitest/config';

// Unit tests run in a non-IST zone so any accidental host-TZ dependency fails on the IST dev box too
// (CLAUDE.md §6; Slice 1.8 mutant M12). Workers inherit this env.
process.env.TZ = 'America/New_York';

export default defineConfig({
  test: {
    passWithNoTests: false,
    projects: [
      {
        test: {
          name: 'node',
          include: [
            'tools/test/**/*.test.mjs',
            'packages/*/test/**/*.test.ts',
            'apps/*/test/**/*.test.{ts,tsx}',
            'tools/mock-printer/test/**/*.test.ts',
          ],
          exclude: ['**/node_modules/**', '**/dist/**', 'tools/dag-fixtures/**', '**/*.pg16.test.ts'],
        },
      },
      'apps/web/vitest.config.ts',
    ],
  },
});
