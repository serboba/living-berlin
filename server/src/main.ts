// Living Berlin server: polls open data feeds server-side, caches them, serves compact JSON and the built web app.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Runner, isStale } from './core/connector.ts';
import { brightskyRadar } from './connectors/brightsky-radar.ts';
import { nextbike } from './connectors/nextbike.ts';
import { brightskyWeather } from './connectors/brightsky-weather.ts';
import { vbbGtfsRt } from './connectors/vbb-gtfsrt.ts';
import { openMeteoClouds } from './connectors/openmeteo-clouds.ts';
import { TransitService } from './transit/service.ts';
import type { Mode } from '../../shared/transit.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = +(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const DIST = path.join(ROOT, 'dist');
const DISABLE = process.env.DISABLE_CONNECTORS ? new RegExp(process.env.DISABLE_CONNECTORS) : null;

const runner = new Runner();
const radar = DISABLE?.test('brightsky-radar') ? null : runner.add(brightskyRadar);
const bikes = DISABLE?.test('nextbike') ? null : runner.add(nextbike);
const weather = DISABLE?.test('brightsky-weather') ? null : runner.add(brightskyWeather);
const rt = DISABLE?.test('vbb-gtfsrt') ? null : runner.add(vbbGtfsRt);
const clouds = DISABLE?.test('openmeteo-clouds') ? null : runner.add(openMeteoClouds);
// Plug-in feeds: every server/src/feeds/<name>.ts default-exports a Connector (or an array of them) and is served at
// GET /api/feeds/<connector id> as { updated, stale, error, data }. No edits to this file needed to add one.
const feeds = new Map<string, ReturnType<Runner['add']>>();
const FEEDS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'feeds');
for (const f of fs.existsSync(FEEDS_DIR) ? fs.readdirSync(FEEDS_DIR).sort() : []) {
  if (!/^[a-z0-9].*\.ts$/.test(f) || f.endsWith('.test.ts')) continue; // files starting with _ are helpers
  try {
    const mod = await import(path.join(FEEDS_DIR, f));
    for (const c of [mod.default].flat().filter(Boolean)) if (!DISABLE?.test(c.id)) feeds.set(c.id, runner.add(c));
  } catch (e) {
    console.error(`[feeds] could not load ${f}:`, e);
  }
}

const transit = new TransitService(path.join(DATA_DIR, 'transit-index.json.gz'));
if (!DISABLE?.test('transit')) transit.start();

const STATIC_CREDITS = [
  'Base map: © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles',
  'Concept: inspired by Living DC (asbadatala) and Living Boston (Philip Anderson)',
];

function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown, maxAge = 0) {
  const json = Buffer.from(JSON.stringify(body));
  const headers: http.OutgoingHttpHeaders = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
  };
  if (json.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    headers['content-encoding'] = 'gzip';
    res.writeHead(status, headers).end(zlib.gzipSync(json, { level: 5 }));
  } else {
    res.writeHead(status, headers).end(json);
  }
}

function layerMeta(s: { updated: number | null; lastError: string | null; intervalMs: number; id: string; attribution: string; data: unknown } | null) {
  if (!s) return { updated: null, stale: true, error: 'disabled' };
  return { updated: s.updated, stale: isStale(s as any), error: s.lastError };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  let file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
  if (!file.startsWith(DIST)) return res.writeHead(403).end();
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) return res.writeHead(404, { 'content-type': 'text/plain' }).end('web app not built: run npm run build');
  const ext = path.extname(file);
  const immutable = pathname.startsWith('/assets/');
  const body = fs.readFileSync(file);
  const headers: http.OutgoingHttpHeaders = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  };
  if (['.js', '.css', '.html', '.json', '.svg', '.map'].includes(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    headers['content-encoding'] = 'gzip';
    return res.writeHead(200, headers).end(zlib.gzipSync(body));
  }
  res.writeHead(200, headers).end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname;
  try {
    if (p === '/healthz') return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    if (p === '/api/status') {
      return send(req, res, 200, {
        connectors: runner.status(),
        transit: { status: transit.status, error: transit.error, built: transit.engine?.index.generated ?? null },
        credits: [...runner.status().map((s) => s.attribution), ...STATIC_CREDITS],
      });
    }
    if (p === '/api/radar') return send(req, res, 200, { ...layerMeta(radar), data: radar?.data ?? null }, 60);
    if (p === '/api/bikes') return send(req, res, 200, { ...layerMeta(bikes), data: bikes?.data ?? null }, 15);
    if (p === '/api/weather') return send(req, res, 200, { ...layerMeta(weather), data: weather?.data ?? null }, 60);
    if (p === '/api/clouds') return send(req, res, 200, { ...layerMeta(clouds), data: clouds?.data ?? null }, 300);
    if (p === '/api/transit/routes') {
      return send(req, res, 200, { version: transit.engine?.index.generated ?? null, routes: transit.routes() }, 300);
    }
    if (p === '/api/transit/vehicles') {
      const snap = transit.vehicles(rt?.data ?? null);
      return send(req, res, 200, {
        status: transit.status,
        version: transit.engine?.index.generated ?? null,
        realtime: { ...layerMeta(rt), feedTime: rt?.data?.feedTime ?? null, trips: rt?.data?.trips.size ?? 0 },
        ...(snap ?? { t0: null, t1: null, vehicles: [], counts: {}, withRealtime: 0 }),
      });
    }
    if (p === '/api/transit/lines') {
      const modes = (url.searchParams.get('modes') ?? 'ubahn,sbahn,tram,rail,ferry').split(',').filter((m) => /^(ubahn|sbahn|tram|bus|ferry|rail)$/.test(m)) as Mode[];
      return send(req, res, 200, { version: transit.engine?.index.generated ?? null, lines: transit.lines(modes) }, 3600);
    }
    if (p.startsWith('/api/transit/trip/')) {
      const d = transit.engine?.tripDetail(decodeURIComponent(p.slice('/api/transit/trip/'.length)), rt?.data ?? null);
      return d ? send(req, res, 200, d, 10) : send(req, res, 404, { error: 'unknown trip' });
    }
    if (p.startsWith('/api/feeds/')) {
      const s = feeds.get(decodeURIComponent(p.slice('/api/feeds/'.length)));
      if (!s) return send(req, res, 404, { error: 'unknown feed' });
      return send(req, res, 200, { ...layerMeta(s), data: s.data ?? null }, Math.min(300, Math.max(5, Math.round(s.intervalMs / 4000))));
    }
    if (p.startsWith('/api/')) return send(req, res, 404, { error: 'not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405).end();
    serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    send(req, res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, HOST, () => console.log(`living-berlin on http://${HOST}:${PORT}`));
const shutdown = () => { runner.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
