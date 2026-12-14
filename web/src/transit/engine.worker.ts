/// <reference lib="webworker" />
// Vehicle positions, computed in the browser. The server (Cloudflare Durable Object or the Node dev server) only
// provides the weekly-built timetable index and a compact window of live GTFS-RT predictions (shared/rt.ts).
// Runs in a Web Worker so parsing the ~34 MB index and computing snapshots never blocks rendering.
import { TransitEngine, berlinYmd } from '../../../shared/transit-engine.ts';
import { buildLines } from '../../../shared/transit-lines.ts';
import { TransitSearch } from '../../../shared/transit-search.ts';
import { decodeRt, decodeTrip, RT_AHEAD_S, type RTData, type RTWire } from '../../../shared/rt.ts';
import { lineColor, lineKey, type Mode, type TransitIndex, type TransitLine } from '../../../shared/transit.ts';
import type { TransitRequest, TransitReply, RealtimeMeta, TransitStatus } from './protocol.ts';
import { LiveMatcher, type LiveWire } from '../../../shared/realtime-positions.ts';

const RT_POLL_MS = 15_000;

let engine: TransitEngine | null = null;
let version: string | null = null;
let indexState: TransitStatus = 'loading';
let indexError: string | null = null;
let indexLoading: Promise<void> | null = null;
let rt: RTData | null = null;
let realtime: RealtimeMeta = { updated: null, stale: true, error: null, feedTime: null, trips: 0 };
/** Server clock minus device clock (ms), from the Date header; ignored when under 2 s. */
let clockOffsetMs = 0;
const now = () => Date.now() + clockOffsetMs;

interface RtResponse {
  updated: number | null; stale: boolean; error: string | null; trips: number; rt: RTWire | null;
  transit: { status: TransitStatus; error: string | null; built: number | null; indexUrl: string };
}

async function loadIndex(url: string, built: number | null) {
  indexState = 'loading';
  const res = await fetch(built ? `${url}?v=${built}` : url);
  if (!res.ok) throw new Error(`transit index: HTTP ${res.status}`);
  let bytes = new Uint8Array(await res.arrayBuffer());
  // The file is gzip; some hosts decode it on the way (Content-Encoding), so only inflate if it still is.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  const index = JSON.parse(new TextDecoder().decode(bytes)) as TransitIndex;
  engine = new TransitEngine(index);
  search = null;
  version = index.generated;
  linesCache.clear();
  indexState = 'ready';
  indexError = null;
}

/** Default index location, used when /api/transit/rt can't be reached (the index is a static asset). */
const DEFAULT_INDEX_URL = '/data/transit-index.json.gz';
/** builtAt while the index was loaded without knowing its build time (the realtime API was down). */
const UNVERSIONED = 'unversioned';
let builtAt: string | null = null;

function startIndexLoad(url: string, built: number | null, tag: string | null) {
  builtAt = tag;
  indexLoading = loadIndex(url, built)
    .catch((e) => { console.error('[transit] index load failed:', e); indexError = String(e); if (!engine) indexState = 'error'; builtAt = null; })
    .finally(() => { indexLoading = null; });
}

// ---------- live positions (BVG HAFAS radar via the server, shared/realtime-positions.ts) ----------
/** A live fix older than this is ignored and the vehicle drifts back to the timetable estimate. */
const LIVE_MAX_AGE_S = 90;
let liveData: LiveWire | null = null;
let liveMeta: { updated: number | null; stale: boolean; error: string | null } = { updated: null, stale: true, error: null };
let matcher: LiveMatcher | null = null;
let matchedT = 0;

async function pollLive() {
  try {
    const res = await fetch('/api/feeds/bvg-radar', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = (await res.json()) as { updated: number | null; stale: boolean; error: string | null; data: LiveWire | null };
    liveMeta = { updated: d.updated, stale: d.stale, error: d.error };
    if (d.data) liveData = d.data;
  } catch (e) {
    liveMeta = { ...liveMeta, stale: true, error: String(e) };
  }
}

/** Match new radar data to GTFS trips (once per radar snapshot, ~30 ms). */
function liveState(nowS: number, rtNow: RTData | null) {
  if (!engine) return null;
  if (!matcher || matcher.engine !== engine) { matcher = new LiveMatcher(engine); matchedT = 0; }
  if (liveData && liveData.t !== matchedT && nowS - liveData.t < LIVE_MAX_AGE_S) {
    matcher.match(liveData, rtNow);
    matchedT = liveData.t;
  }
  return { offsets: matcher.offsets(nowS, LIVE_MAX_AGE_S), live: matcher.liveKeys(nowS, LIVE_MAX_AGE_S), hide: matcher.cancelled };
}

async function pollRt() {
  try {
    // no-store: a cached copy would carry an old Date header and fake a clock skew
    const res = await fetch('/api/transit/rt', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const date = Date.parse(res.headers.get('date') ?? '');
    if (Number.isFinite(date)) { const off = date - Date.now(); clockOffsetMs = Math.abs(off) > 2000 ? off : 0; }
    const d = (await res.json()) as RtResponse;
    rt = d.rt ? decodeRt(d.rt) : rt;
    realtime = { updated: d.updated, stale: d.stale, error: d.error, feedTime: d.rt?.feedTime ?? null, trips: d.trips };
    const t = d.transit;
    if (t.status !== 'ready') { if (!engine) { indexState = t.status; indexError = t.error; } return; }
    const wanted = t.built ? new Date(t.built).toISOString() : null;
    // an index loaded while the API was down is kept; only a later rebuild replaces it
    if (engine && builtAt === UNVERSIONED) builtAt = wanted;
    if ((!engine || (wanted && builtAt !== wanted)) && !indexLoading) startIndexLoad(t.indexUrl, t.built, wanted);
  } catch (e) {
    realtime = { ...realtime, stale: true, error: String(e) };
    // Vehicles can still run on the timetable alone: don't let a realtime outage block the index download.
    if (!engine && !indexLoading) startIndexLoad(DEFAULT_INDEX_URL, null, UNVERSIONED);
  }
}

const linesCache = new Map<string, TransitLine[]>();
function lines(modes: Mode[]): TransitLine[] {
  if (!engine) return [];
  const key = [...modes].sort().join(',');
  let l = linesCache.get(key);
  if (!l) {
    l = buildLines(engine.index, { modes, ...(modes.includes('bus') ? { simplifyM: 6, minRunM: 200 } : {}) });
    linesCache.set(key, l);
  }
  return l;
}

async function tripDetail(key: string) {
  if (!engine) return null;
  const [tripId, ymd] = key.split('|');
  const full = `${tripId}|${/^\d{8}$/.test(ymd ?? '') ? ymd : berlinYmd(now())}`;
  let data = rt;
  try {
    const r = await fetch(`/api/transit/rt/trip/${encodeURIComponent(full)}`);
    const d = await r.json();
    if (d.trip) data = { feedTime: d.trip.feedTime, trips: new Map([[full, decodeTrip(d.trip)]]) };
  } catch { /* fall back to the window we have */ }
  return engine.tripDetail(full, data, now());
}

// ---------- search (lookup tables built on first use, ~120 ms) ----------
let search: TransitSearch | null = null;
const searcher = () => (engine ? (search ??= new TransitSearch(engine)) : null);
/** The realtime window, if it still covers now (see 'vehicles'). */
const freshRt = () => (rt && now() / 1000 - rt.feedTime < RT_AHEAD_S ? rt : null);

async function handle(req: TransitRequest): Promise<unknown> {
  if (indexLoading && req.op !== 'vehicles') await indexLoading;
  switch (req.op) {
    case 'vehicles': {
      if (!engine) return { status: indexState, error: indexError, version: null, realtime, t0: null, t1: null, vehicles: [], counts: {}, withRealtime: 0 };
      // The window only holds predictions up to RT_AHEAD_S past the feed time: older data would show stale delays.
      const fresh = rt && now() / 1000 - rt.feedTime < RT_AHEAD_S ? rt : null;
      const ls = liveState(now() / 1000, fresh);
      const snap = engine.snapshot(now(), fresh, 6, true, ls ? { offsets: ls.offsets, hide: ls.hide } : undefined);
      // per vehicle: 1 = position from a fresh live fix, 0 = timetable estimate
      const livePos = new Uint8Array(snap.vehicles.length);
      let liveCount = 0;
      if (ls) snap.vehicles.forEach((v, k) => { if (ls.live.has(v[7])) { livePos[k] = 1; liveCount++; } });
      const liveInfo = {
        ...liveMeta,
        t: liveData?.t ?? null,
        positioned: liveCount,
        cancelledHidden: ls?.hide.size ?? 0,
        cancelled: ls ? [...ls.hide] : [],
        match: matcher?.stats ?? null,
      };
      return { status: 'ready', version, realtime, ...snap, livePos, live: liveInfo };
    }
    case 'routes':
      return { version, routes: engine?.index.routes.map((r) => ({ name: r.name, mode: r.mode, color: lineColor(r.name, r.mode, r.color), line: lineKey(r.mode, r.name) })) ?? [] };
    case 'lines':
      return { version, lines: lines(req.modes) };
    case 'trip':
      return tripDetail(req.key);
    case 'search':
      return searcher()?.search(req.q, { near: req.near }) ?? null;
    case 'departures':
      return searcher()?.departures(req.station, now(), freshRt(), { limit: req.limit, horizonSec: req.horizonSec }) ?? null;
    case 'line':
      return searcher()?.line(req.key, now(), freshRt()) ?? null;
    case 'stations':
      return searcher()?.stations() ?? null;
  }
}

self.onmessage = async (ev: MessageEvent<TransitRequest>) => {
  const req = ev.data;
  let reply: TransitReply;
  try { reply = { id: req.id, ok: true, value: await handle(req) }; } catch (e) { reply = { id: req.id, ok: false, error: String(e) }; }
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(reply);
};

void pollRt();
setInterval(pollRt, RT_POLL_MS);
void pollLive();
setInterval(pollLive, RT_POLL_MS);
