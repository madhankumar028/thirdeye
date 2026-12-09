import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI lives in ui/ and is built into dist/ui, which the CLI serves.
// In dev (`npm run dev:ui`), API calls are proxied to `npm run dev:server`.
export default defineConfig({
  root: 'ui',
  plugins: [react()],
  build: {
    outDir: '../dist/ui',
    emptyOutDir: true,
  },
  server: {
    proxy: { '/api': 'http://127.0.0.1:4317' },
  },
});
