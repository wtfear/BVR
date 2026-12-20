/// <reference types="node" />
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * `vite preview` behaves like production Caddy (C2:L569 `try_files {path} {path}/index.html /index.html`): a request
 * for /about gets the pre-rendered dist/about/index.html (Slice 3.5), not the SPA shell. Preview only; the dev server
 * and the build are unchanged. Used by the Slice 3.6 E2E suite.
 */
function previewTryFilesLikeCaddy(): Plugin {
  return {
    name: 'bvr-preview-try-files',
    configurePreviewServer(server) {
      const outDir = resolve(server.config.root, server.config.build.outDir);
      server.middlewares.use((req, _res, next) => {
        const [path = '/', query] = (req.url ?? '/').split('?');
        if (/^(\/[a-z0-9-]+)+$/.test(path) && existsSync(join(outDir, path, 'index.html'))) {
          req.url = `${path}/index.html${query === undefined ? '' : `?${query}`}`;
        }
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000';

  return {
    plugins: [react(), tailwindcss(), previewTryFilesLikeCaddy()],
    // BD-147: the zod-free contracts entry (BD-33) is read from its source, so the web build never needs a built
    // packages/contracts/dist. The deploy job builds only the web; the first value import (repricePaise, BD-141)
    // broke deploy-prod #29 when it found no dist.
    resolve: {
      alias: [{ find: /^@bvr\/contracts\/types$/, replacement: resolve(import.meta.dirname, '../../packages/contracts/src/types.ts') }],
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: false,
          ws: false,
        },
        // Dev menu photos: the mock storage adapter serves them from the API (apps/api/src/app.ts /dev-media/menu/:file).
        '/dev-media': {
          target: apiTarget,
          changeOrigin: false,
        },
      },
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      // dist/.vite/manifest.json lets the bundle gate (BD-90 a) find exactly what `/` loads first.
      manifest: true,
    },
  };
});
