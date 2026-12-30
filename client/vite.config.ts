import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const apiProxyTarget = process.env['VITE_API_BASE_URL'] || 'http://localhost:3000';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'local-favicon',
      apply: 'serve',
      transformIndexHtml(html) {
        return html.replace('/favicon.svg?v=2', '/favicon-local.svg?v=1');
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
      '/news/feed': {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
