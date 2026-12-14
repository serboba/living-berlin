// Test server for the browser e2e / visual suite (tests/e2e/*.spec.mjs).
//
// Builds the classic app (web/) into node_modules/.cache/lb-e2e/classic with base /classic/ (the production layout
// since the engine became the site root) and, unless E2E_ENGINE=0, the engine (engine/web/) into .../engine, then serves:
//   /classic/*      the classic build
//   /*              the engine build (index.html for unknown paths, like the Worker's SPA fallback)
//   /city/*         the engine's baked city: engine/cities/berlin/city/ (tracked), else data/city/
//   /api/*          recorded fixtures from tests/fixtures/api/ (frozen data). E2E_RECORD=1 proxies to the live site
//                   (E2E_LIVE, default https://living-berlin.pages.dev) and writes what it gets into the fixtures.
//   /data/*         tests/fixtures/data/ (a small tree/transit subset, so frames are stable and CI needs no build data)
//
// Usage: node tests/e2e/server.mjs [--port 4180] [--no-build]
// The Vite configs are read as they are; only base and outDir are overridden here.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const fixtures = path.join(repo, 'tests/fixtures');
const cache = process.env.E2E_CACHE ? path.resolve(process.env.E2E_CACHE) : path.join(repo, 'node_modules/.cache/lb-e2e');
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1] > 0 ? args[args.indexOf('--port') + 1] : process.env.E2E_PORT || 4180);
const noBuild = args.includes('--no-build') || process.env.E2E_SKIP_BUILD === '1';
const RECORD = process.env.E2E_RECORD === '1';
const LIVE = (process.env.E2E_LIVE || 'https://living-berlin.pages.dev').replace(/\/$/, '');
const withEngine = process.env.E2E_ENGINE !== '0';

async function build() {
  const { build: viteBuild } = await import('vite');
  const t0 = Date.now();
  await viteBuild({
    configFile: path.join(repo, 'web/vite.config.ts'), base: '/classic/', logLevel: 'warn',
    build: { outDir: path.join(cache, 'classic'), emptyOutDir: true, reportCompressedSize: false },
  });
  if (withEngine) {
    try {
      await viteBuild({
        configFile: path.join(repo, 'engine/web/vite.config.ts'), base: '/', logLevel: 'warn',
        build: { outDir: path.join(cache, 'engine'), emptyOutDir: true, reportCompressedSize: false },
      });
    } catch (e) {
      // the engine specs fail on their own (no page); the classic suite still runs
      console.error('[e2e-server] engine build failed:', e?.message ?? e);
    }
  }
  console.log(`[e2e-server] built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.gz': 'application/octet-stream', '.bin': 'application/octet-stream',
  '.txt': 'text/plain', '.pbf': 'application/x-protobuf', '.ico': 'image/x-icon',
};

function sendFile(res, file, extraHeaders = {}) {
  const ext = path.extname(file);
  res.writeHead(200, { 'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-store', ...extraHeaders });
  fs.createReadStream(file).pipe(res);
}
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
/** path inside root, or null for traversal */
function inside(root, rel) {
  const f = path.normalize(path.join(root, rel));
  return f.startsWith(root + path.sep) || f === root ? f : null;
}

/** Fixture file name for an /api request: path + a sanitized query string. */
export function apiFixtureName(url) {
  const u = new URL(url, 'http://x');
  const q = [...u.searchParams.entries()].filter(([k]) => k !== '_' && k !== 't').sort()
    .map(([k, v]) => `${k}=${v}`).join('&');
  const base = u.pathname.replace(/^\/api\//, '').replace(/[^a-zA-Z0-9_.-]+/g, '__');
  return (q ? `${base}@${q.replace(/[^a-zA-Z0-9_.=-]+/g, '_')}` : base).slice(0, 180) + '.json';
}

async function api(req, res) {
  const name = apiFixtureName(req.url);
  const file = path.join(fixtures, 'api', name);
  if (RECORD) {
    try {
      const r = await fetch(LIVE + req.url, { headers: { 'accept-encoding': 'identity' } });
      const body = Buffer.from(await r.arrayBuffer());
      if (r.ok) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const type = r.headers.get('content-type') ?? '';
        let json;
        try { json = type.includes('json') ? JSON.parse(body.toString('utf8')) : undefined; } catch { json = undefined; }
        // JSON answers are stored as JSON (smaller, diffable; make-data-fixtures.mjs trims them), others as base64
        fs.writeFileSync(file, JSON.stringify({ status: r.status, type, date: r.headers.get('date'), url: req.url, ...(json !== undefined ? { json } : { body: body.toString('base64') }) }));
      }
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', date: r.headers.get('date') || new Date().toUTCString() });
      res.end(body);
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(e) }));
    }
    return;
  }
  if (!isFile(file)) {
    // a fixture for the same path with other query values will do (e.g. /api/weather?lat=..&lon=..)
    const prefix = name.split('@')[0].replace(/\.json$/, '');
    const alt = fs.existsSync(path.join(fixtures, 'api')) && fs.readdirSync(path.join(fixtures, 'api')).find((f) => f === `${prefix}.json` || f.startsWith(`${prefix}@`));
    if (!alt) {
      console.log(`[e2e-server] no fixture for ${req.url}`);
      res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'no fixture' }));
      return;
    }
    return serveFixture(path.join(fixtures, 'api', alt), res);
  }
  serveFixture(file, res);
}
function serveFixture(file, res) {
  const f = JSON.parse(fs.readFileSync(file, 'utf8'));
  // the recorded Date header: the transit worker corrects its clock by it, so it must agree with the frozen clock
  res.writeHead(f.status, { 'content-type': f.type || 'application/json', date: f.date || new Date().toUTCString(), 'cache-control': 'no-store' });
  res.end(f.json !== undefined ? JSON.stringify(f.json) : Buffer.from(f.body, 'base64'));
}

/** Recorded file for an external URL: tests/fixtures/web/<host>/<path>[@query] (+ .meta.json with status and type). */
function externalFile(host, pathname, search) {
  let p = pathname.replace(/\/$/, '/index');
  if (search) p += '@' + search.slice(1).replace(/[^a-zA-Z0-9_.=-]+/g, '_').slice(0, 80);
  return path.join(fixtures, 'web', host.replace(/[^a-zA-Z0-9.-]/g, '_'), ...p.split('/').filter(Boolean).map((s) => s.replace(/[^a-zA-Z0-9_.@=-]/g, '_')));
}
async function external(req, res, u) {
  const m = /^\/__ext\/([^/]+)(\/.*)?$/.exec(u.pathname);
  if (!m) { res.writeHead(400); res.end(); return; }
  const [, host, rest = '/'] = m;
  const file = externalFile(host, rest, u.search), meta = file + '.meta.json';
  const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  const cached = externalFile(host, rest, u.search).replace(path.join(fixtures, 'web'), path.join(cache, 'web'));
  // E2E_EXT: "record" stores answers in tests/fixtures/web (committed); "cache" (default) serves the fixtures, else a
  // local cache, else fetches live into that cache (the base map's vector tiles are ~0.5 MB each: too big to commit);
  // "offline" answers 404 for anything not in the fixtures.
  const mode = RECORD ? 'record' : process.env.E2E_EXT || 'cache';
  if (!(isFile(meta) && isFile(file)) && mode === 'cache' && isFile(cached + '.meta.json')) {
    const { status, type } = JSON.parse(fs.readFileSync(cached + '.meta.json', 'utf8'));
    res.writeHead(status, { 'content-type': type, ...cors });
    fs.createReadStream(cached).pipe(res);
    return;
  }
  if ((mode === 'record' || mode === 'cache') && !isFile(meta)) {
    const into = mode === 'record' ? file : cached;
    try {
      const r = await fetch(`https://${host}${rest}${u.search}`);
      const body = Buffer.from(await r.arrayBuffer());
      const type = r.headers.get('content-type') || 'application/octet-stream';
      if (r.ok) {
        fs.mkdirSync(path.dirname(into), { recursive: true });
        fs.writeFileSync(into, body);
        fs.writeFileSync(into + '.meta.json', JSON.stringify({ status: r.status, type }));
      } else console.log(`[e2e-server] https://${host}${rest}: HTTP ${r.status}`);
      res.writeHead(r.status, { 'content-type': type, ...cors }); res.end(body);
    } catch (e) {
      console.log(`[e2e-server] fetch failed: https://${host}${rest}: ${e}`);
      res.writeHead(502, cors); res.end();
    }
    return;
  }
  if (isFile(meta) && isFile(file)) {
    const { status, type } = JSON.parse(fs.readFileSync(meta, 'utf8'));
    res.writeHead(status, { 'content-type': type, ...cors });
    fs.createReadStream(file).pipe(res);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain', ...cors }); res.end('not recorded');
}

function cityDir() {
  for (const d of [path.join(repo, 'engine/cities/berlin/city'), path.join(repo, 'data/city')]) if (isFile(path.join(d, 'meta.json'))) return d;
  return null;
}

function handler(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p.startsWith('/api/')) return void api(req, res);
  if (p.startsWith('/__ext/')) return void external(req, res, u);
  if (p === '/healthz') { res.writeHead(200); res.end('ok'); return; }
  if (p.startsWith('/data/')) {
    const f = inside(path.join(fixtures, 'data'), p.slice('/data/'.length));
    if (f && isFile(f)) return sendFile(res, f);
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return;
  }
  if (p.startsWith('/city/')) {
    const dir = cityDir();
    const f = dir && inside(dir, p.slice('/city/'.length));
    if (f && isFile(f)) return sendFile(res, f);
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return;
  }
  if (p === '/classic') { res.writeHead(301, { location: '/classic/' + u.search + u.hash }); res.end(); return; }
  const [root, rel] = p.startsWith('/classic/') ? [path.join(cache, 'classic'), p.slice('/classic/'.length)] : [path.join(cache, 'engine'), p.slice(1)];
  let f = inside(root, rel || 'index.html');
  if (f && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (f && isFile(f)) return sendFile(res, f);
  if (path.extname(p)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  const index = path.join(root, 'index.html');
  if (isFile(index)) return sendFile(res, index);
  res.writeHead(404); res.end('not built');
}

if (!noBuild) await build();
http.createServer(handler).listen(port, '127.0.0.1', () => console.log(`[e2e-server] http://127.0.0.1:${port}/classic/ ${RECORD ? `(recording /api from ${LIVE})` : '(fixtures)'}`));
