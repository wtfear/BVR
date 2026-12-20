// apps/web tests for Stryker, run from the repo root: the web config with its own folder as the root, so its
// relative setup file and aliases resolve as they do under `vitest` in apps/web.
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import webConfig from '../../apps/web/vitest.config.ts';

const root = fileURLToPath(new URL('../../apps/web/', import.meta.url));
export default defineConfig((env) => mergeConfig(typeof webConfig === 'function' ? webConfig(env) : webConfig, { root }));
