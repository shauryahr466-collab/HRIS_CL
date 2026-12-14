import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const previewHost = process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS;
// The API port is configurable so a preview can run beside another app that
// already owns 3000. A normal install keeps the default.
const apiOrigin = process.env.API_ORIGIN || 'http://127.0.0.1:3000';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    strictPort: false,
    allowedHosts: previewHost ? previewHost.split(',').map((h) => h.trim()).filter(Boolean) : undefined,
    proxy: {
      '/api': { target: apiOrigin, changeOrigin: false },
      '/iclock': { target: apiOrigin, changeOrigin: false },
      '/ws': { target: apiOrigin.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
