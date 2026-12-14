import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// The classic MapLibre/deck.gl app, served at /classic/ since the 3D engine became the site root (Dec 2026).
// It builds after the engine (which empties dist/), into dist/classic/. /api/* and /data/* stay at the site root.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/classic/',
  build: { outDir: fileURLToPath(new URL('../dist/classic', import.meta.url)), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // satellite.js ships optional WASM workers with top-level await; ES-format workers build them.
  worker: { format: 'es' },
  server: { port: 5173, proxy: { '/api': process.env.VITE_API || 'http://127.0.0.1:8787', '/healthz': process.env.VITE_API || 'http://127.0.0.1:8787', '/data': process.env.VITE_API || 'http://127.0.0.1:8787' } },
});
