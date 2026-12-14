// Living Berlin Node server (local development and self-hosting): polls the open data feeds, caches them, serves
// the same JSON API as the Cloudflare Worker (core/api.ts) and the built web app. Production runs on Cloudflare (cf/).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Runner } from './core/connector.ts';
import { allConnectors } from './core/all-connectors.ts';
import { handleApi, type TransitInfo } from './core/api.ts';
import { setStoreBackend } from './core/store.ts';
import { fileStore } from './core/store-node.ts';
import { TransitService } from './transit/service.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = +(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const DIST = path.join(ROOT, 'dist');
const DISABLE = process.env.DISABLE_CONNECTORS ? new RegExp(process.env.DISABLE_CONNECTORS) : null;
const INDEX_URL = '/data/transit-index.json.gz';

// Connector snapshots (OSM, landmarks, TLEs) persist as files under DATA_DIR.
setStoreBackend(fileStore(DATA_DIR));

// Core layers + every plug-in feed (server/src/feeds/*.ts, listed in feeds/_registry.ts).
const runner = new Runner();
for (const c of allConnectors(DISABLE)) runner.add(c);

const transit = new TransitService(path.join(DATA_DIR, 'transit-index.json.gz'));
if (!DISABLE?.test('transit')) transit.start();
const transitInfo = (): TransitInfo => ({ status: transit.status, error: transit.error, built: transit.built(), indexUrl: INDEX_URL });

function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown, maxAge = 0) {
  sendRaw(req, res, status, JSON.stringify(body), maxAge);
}

function sendRaw(req: http.IncomingMessage, res: http.ServerResponse, status: number, text: string, maxAge = 0) {
  const json = Buffer.from(text);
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

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  let file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
  if (!file.startsWith(DIST)) return res.writeHead(403).end();
  // a folder serves its own index.html (/classic/), anything missing the engine at the root (single-page fallback)
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) return res.writeHead(404, { 'content-type': 'text/plain' }).end('web app not built: run npm run build');
  const ext = path.extname(file);
  const immutable = pathname.startsWith('/assets/') || pathname.startsWith('/classic/assets/');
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
    if (p === INDEX_URL) {
      const f = transit.file;
      if (!fs.existsSync(f)) return res.writeHead(404, { 'content-type': 'text/plain' }).end('transit index not built yet');
      return res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-cache' }).end(fs.readFileSync(f));
    }
    if (p.startsWith('/api/')) {
      const r = handleApi(p, { states: runner.states, transit: transitInfo() });
      return sendRaw(req, res, r.status, r.body, r.maxAge);
    }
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
