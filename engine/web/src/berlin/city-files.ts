// The baked city lives under /city/ as gzip files (`g/3_-2.bin.gz`, `places.json.gz`, ...), exactly as the bake writes
// them. Living Boston's Node server sent them with `Content-Encoding: gzip`; Workers Static Assets and Vite serve a file
// as it is, so the browser gets the gzip bytes and we inflate them here (DecompressionStream, off the main thread for
// tiles since tile.worker.ts calls this too). If a host does set Content-Encoding, the bytes arrive inflated and pass through.
//
// Tiles stay at the site root (/city/*), not under the app's base (/3d/), so other apps and tools can share them.
// VITE_CITY_BASE (build time) moves them to another origin, e.g. https://living-berlin.<account>.workers.dev/city/,
// so tile requests skip a front door that bills per request (the pages.dev forwarder); /city/* sends CORS headers.
const BASE = (import.meta.env?.VITE_CITY_BASE as string | undefined) || '/city/';

const GZ = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;

/** Uncompressed bytes of a gzip (or plain) body. */
export async function inflate(b: Uint8Array): Promise<ArrayBuffer> {
  if (!GZ(b)) return b.slice().buffer;
  return new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/** A static host's SPA fallback answers a missing file with the app's index.html and status 200: that is a 404 here. */
const missing = (r: Response) => !r.ok || (r.headers.get('content-type') ?? '').includes('text/html');

/**
 * fetch() for a baked city file, by the path the engine always used (`/city/meta.json`, `/city/g/1_2.bin?v=...`).
 * Tries `<path>.gz` first, then the plain file. Resolves to a Response with the inflated body, or a 404 Response.
 */
export async function cityFetch(path: string, init?: RequestInit): Promise<Response> {
  const a = new URL(path, location.href), rebase = a.origin === location.origin && a.pathname.startsWith('/city/');
  const u = rebase ? new URL(BASE + a.pathname.slice(6) + a.search, location.href) : a, plain = new URL(u.href), json = /\.json$/.test(u.pathname);
  u.pathname += '.gz';
  for (const url of [u, plain]) {
    const r = await fetch(url, init);
    if (missing(r)) { void r.body?.cancel(); continue; }
    const body = await inflate(new Uint8Array(await r.arrayBuffer()));
    return new Response(body, { status: 200, headers: { 'content-type': json ? 'application/json' : 'application/octet-stream' } });
  }
  return new Response(null, { status: 404 });
}
