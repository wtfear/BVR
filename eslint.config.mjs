// Flat config (Slice 0.7). The DAG deny-lists come from tools/lib/dag-policy.mjs.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { DAG_DENY } from './tools/lib/dag-policy.mjs';

const SRC = '**/*.{ts,tsx,mts,cts,js,mjs,cjs}';

export default defineConfig([
  globalIgnores(['**/node_modules/**', '**/dist/**', '**/dist-types/**', 'coverage/**', 'archive/**', 'tools/dag-fixtures/**', '.claude/**']),
  { files: [SRC], extends: [js.configs.recommended] },
  { files: ['**/*.{ts,tsx,mts,cts}'], extends: [tseslint.configs.recommended] },
  {
    files: ['**/*.{js,mjs,cjs}', 'packages/**/*.ts', 'apps/api/**/*.ts', 'tools/**/*.ts', '*.ts', 'apps/web/vite.config.ts'],
    languageOptions: { globals: { ...globals.node } },
  },
  { files: ['apps/web/src/**/*.{ts,tsx}'], languageOptions: { globals: { ...globals.browser } } },
  // BD-90: the service worker runs in a worker scope; the visual-QA script is Node that also runs code in the page.
  { files: ['apps/web/public/sw.js'], languageOptions: { globals: { ...globals.serviceworker } } },
  { files: ['apps/web/scripts/**/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
    files: ['**/*.{ts,tsx,mts,cts}'],
  },
  // Import-DAG deny-lists. Each entry also covers its mirror under tools/dag-fixtures/ so that
  // `pnpm lint:dag:selftest` exercises exactly these rules.
  ...DAG_DENY.map(({ dir, deny, why }) => ({
    files: [`${dir}/${SRC}`, `tools/dag-fixtures/${dir}/${SRC}`],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: deny, message: `Import-DAG violation: ${why}. See CLAUDE.md.` }] }],
    },
  })),
  // BD-33: the customer bundle must never pull zod (BD-19, CLAUDE.md §8). apps/web value-imports only the
  // zod-free @bvr/contracts/types entry; type-only imports of the root entry or zod are erased and allowed.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [
          { name: '@bvr/contracts', allowTypeImports: true, message: 'BD-33: value-import from @bvr/contracts/types (zod-free) instead.' },
          { name: 'zod', allowTypeImports: true, message: 'BD-33: no runtime zod in apps/web.' },
        ],
      }],
    },
  },
]);
