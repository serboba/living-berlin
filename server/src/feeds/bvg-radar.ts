// Live vehicle movements from BVG's HAFAS "radar" via the public transport.rest API (v6.bvg.transport.rest, by
// Jannis R / derhuerst). Polled server-side only, a few tiled calls every 30 s (the API allows ~100 requests/minute
// per client, and caches each URL for 30 s anyway). Served at /api/feeds/bvg-radar; the transit worker in the
// browser matches the rows to GTFS trips (shared/realtime-positions.ts).
//
// Honest note: HAFAS radar positions are HAFAS's own estimate (timetable + realtime prognoses, interpolated along
// the route), not raw GPS. See NOTES.md "Live positions (BVG radar)".
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { BERLIN } from '../../../shared/geo.ts';
import { parseRadar, tiles, type LiveRow, type LiveWire } from '../../../shared/realtime-positions.ts';

const API = 'https://v6.bvg.transport.rest/radar';
/** Results per call. A tile that returns this many is split next time (HAFAS may cap a call). */
const RESULTS = 1000;
/** Grid size: 2 × 2 tiles over the Berlin bbox = 4 calls per poll = 8 calls/minute. Grows to 3 × 3 if a tile saturates. */
let grid = 2;

async function radarTile([north, west, south, east]: [number, number, number, number]) {
  const q = new URLSearchParams({
    north: String(north), west: String(west), south: String(south), east: String(east),
    results: String(RESULTS), duration: '30', frames: '1', polylines: 'false', language: 'en',
  });
  const res = await fetch(`${API}?${q}`, {
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'accept-encoding': 'gzip, br' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from v6.bvg.transport.rest`);
  const body = (await res.json()) as { movements?: unknown[]; realtimeDataUpdatedAt?: number };
  const date = Date.parse(res.headers.get('date') ?? '');
  // The API caches a URL for 30 s; on a cache hit the data may be up to 30 s older than the Date header.
  const hit = /hit/i.test(res.headers.get('x-cache') ?? '');
  const t = Math.round((Number.isFinite(date) ? date : Date.now()) / 1000) - (hit ? 15 : 0);
  return { movements: body.movements ?? [], rtAt: body.realtimeDataUpdatedAt ?? null, t };
}

export const bvgRadar: Connector<LiveWire> = {
  id: 'bvg-radar',
  intervalMs: 30_000,
  attribution: 'Live vehicle movements: BVG / VBB HAFAS via transport.rest (v6.bvg.transport.rest, derhuerst)',
  async fetch() {
    const list = tiles(BERLIN.bounds, grid);
    const byId = new Map<string, LiveRow>();
    let rtAt: number | null = null, t = 0, saturated = false, failed = 0;
    // sequential: polite, and keeps at most one large response in memory
    for (const tile of list) {
      try {
        const r = await radarTile(tile);
        if (r.movements.length >= RESULTS) saturated = true;
        for (const row of parseRadar(r.movements)) byId.set(row[0], row);
        rtAt = Math.max(rtAt ?? 0, r.rtAt ?? 0) || rtAt;
        t = Math.max(t, r.t);
      } catch (e) {
        failed++;
        if (failed === list.length) throw e;
      }
    }
    if (saturated && grid < 3) grid = 3;
    return { t: t || Math.round(Date.now() / 1000), rtAt, calls: list.length, v: [...byId.values()] };
  },
};

export default bvgRadar;
