import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const apiTarget = env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000';

  return {
    plugins: [react(), tailwindcss()],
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
