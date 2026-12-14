// The 3D engine (Living Boston's renderer, MIT): Living Berlin's main app, served at the site root since Dec 2026
// (the classic MapLibre app moved to /classic/; the Worker redirects old /3d/ links to /).
//   build:  vite build --config engine/web/vite.config.ts     → dist/  (first: it empties dist/; the classic app then builds into dist/classic/)
//   dev:    vite --config engine/web/vite.config.ts           → http://localhost:5174/
// The baked city is not part of this build: tools/fetch-city-tiles.mjs puts it in dist/city/ (production), and the dev
// server serves it from engine/cities/berlin/city/ (tracked), else data/city/ (or CITY_TILES_DIR). /api/* and /data/* (the transit index) go to the classic dev server (npm run dev:server).
import { defineConfig, type Plugin } from 'vite';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, ENGINE } from '../shared/city.ts';

const root = fileURLToPath(new URL('.', import.meta.url)), engine = join(root, '..'), repo = join(engine, '..');
const CITY = check(JSON.parse(readFileSync(join(engine, 'cities/berlin/city.json'), 'utf8')), 'berlin');
const tiles = process.env.CITY_TILES_DIR ? resolve(repo, process.env.CITY_TILES_DIR) : [join(engine, 'cities/berlin/city'), join(repo, 'data/city')].find((d) => existsSync(join(d, 'meta.json'))) ?? join(repo, 'data/city');
const PUBLIC_URL = (process.env.PUBLIC_URL ?? 'https://living-berlin.pages.dev').replace(/\/$/, '');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// a plain horizon for the loading screen (a city may draw its skyline in cities/<id>/boot.svg)
const BOOT = '<svg viewBox="0 0 560 150" aria-hidden="true"><path class="ghost" pathLength="1" d="M0 128H560"/><path class="ink" pathLength="1" d="M0 128H560"/></svg>';

/** The city's facts inlined for the browser, its words in the page; the baked tiles served in dev. */
const city: Plugin = {
  name: 'city',
  config: () => ({ define: { __CITY__: JSON.stringify(CITY) } }),
  transformIndexHtml(html) {
    const bootFile = join(engine, 'cities', CITY.id, 'boot.svg'), boot = existsSync(bootFile) ? readFileSync(bootFile, 'utf8').trim() : BOOT;
    const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', name: CITY.title, description: CITY.description, url: PUBLIC_URL + '/', isPartOf: { '@type': 'WebSite', name: ENGINE.world[0], url: ENGINE.world[1] } }).replace(/</g, '\\u003c');
    const by = `<p>Built on <a href="${esc(ENGINE.repo)}">${esc(ENGINE.title)}</a> (MIT).</p>`;
    return html.replaceAll('%CITY_TITLE%', esc(CITY.title)).replaceAll('%CITY_NAME%', esc(CITY.name)).replaceAll('%CITY_REGION%', esc(CITY.region)).replaceAll('%CITY_DESC%', esc(CITY.description)).replaceAll('%CITY_PICTURE%', esc(CITY.text?.picture ?? CITY.title)).replaceAll('%CITY_LD%', () => ld).replaceAll('%CITY_BY%', () => by).replaceAll('%CITY_BOOT%', boot).replaceAll('%PUBLIC_URL%', PUBLIC_URL);
  },
  configureServer(s) {
    // the baked tiles as files, gzip and all, the way Workers Static Assets serves them (web/src/berlin/city-files.ts inflates)
    s.middlewares.use('/city', (req, res) => {
      const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^([/\\])+/, ''), p = join(tiles, rel);
      if (!rel || rel.includes('..') || !p.startsWith(tiles) || !existsSync(p) || !statSync(p).isFile()) { res.statusCode = 404; res.end(); return; }
      res.setHeader('content-type', p.endsWith('.json') ? 'application/json' : p.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream');
      createReadStream(p).pipe(res);
    });
  },
};

export default defineConfig({
  root,
  base: '/',
  publicDir: join(root, 'static'),
  build: { outDir: join(repo, 'dist'), emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 1200 },
  worker: { format: 'es' },
  server: { port: 5174, host: true, proxy: { '/api': { target: process.env.VITE_API || 'http://127.0.0.1:8787', changeOrigin: true }, '/data': { target: process.env.VITE_API || 'http://127.0.0.1:8787', changeOrigin: true } } },
  preview: { port: 4174 },
  plugins: [city],
});
