import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3000',
          changeOrigin: false,
          ws: false,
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
