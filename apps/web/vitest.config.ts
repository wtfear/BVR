/// <reference types="node" />
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// Prevent Vitest's interactive dependency probe from walking above the workspace directory to %USERPROFILE%/package.json
process.env.VITEST_SKIP_INSTALL_CHECKS ??= '1';

export default defineConfig((env) =>
  mergeConfig(
    typeof viteConfig === 'function' ? viteConfig(env) : viteConfig,
    defineConfig({
      test: {
        environment: 'jsdom',
        setupFiles: ['./src/__tests__/setup.ts'],
        clearMocks: true,
        restoreMocks: true,
        testTimeout: 10_000,
      },
    }),
  ),
);
