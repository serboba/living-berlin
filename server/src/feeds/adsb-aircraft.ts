// Aircraft around Berlin from adsb.lol (community ADS-B network, ODbL 1.0). CLAUDE.md §4.4.
//
// Quota: adsb.lol's /v2 API is metered. Without a key an IP gets ~500 requests/day, so we poll every 180 s
// (480/day). With ADSB_LOL_API_KEY set (sent as `x-api-key`) we poll every 15 s. ADSB_LOL_POLL_MS overrides both.
// Over quota adsb.lol answers 429 + Retry-After: we then skip polls until that time (the layer shows "stale").
// Between polls the browser dead-reckons each plane along its track; this server only ever serves received data.
import { USER_AGENT, type Connector } from '../core/connector.ts';

const URL_ = 'https://api.adsb.lol/v2/lat/52.52/lon/13.405/dist/40'; // radius in nautical miles
const KEY = process.env.ADSB_LOL_API_KEY || '';
const INTERVAL = +(process.env.ADSB_LOL_POLL_MS || 0) || (KEY ? 15_000 : 180_000);
/** How long reported positions are kept for the flight-path trail. */
const TRAIL_KEEP_MS = 20 * 60_000;
const TRAIL_MAX = 12;

export interface Aircraft {
  hex: string; // ICAO 24-bit address (stable id)
  flight: string | null; // callsign, trimmed
  reg: string | null; // registration
  type: string | null; // ICAO type designator, e.g. A320
  cat: string | null; // ADS-B emitter category, e.g. A3
  lon: number;
  lat: number;
  ground: boolean;
  altBaro: number | null; // ft, pressure altitude (null on the ground)
  altGeom: number | null; // ft, GNSS altitude above the WGS84 ellipsoid
  gs: number | null; // ground speed, kt
  track: number | null; // track over ground, deg true
  heading: number | null; // true heading if sent (on the ground often only this)
  vrate: number | null; // ft/min (baro, else geometric)
  squawk: string | null;
  /** ms epoch of the position fix (receiver time: adsb.lol `now` − `seen_pos`) */
  t: number;
  /** ms epoch of the last message of any kind */
  seen: number;
  /** Earlier reported positions of this aircraft from previous polls: [lon, lat, altFt|-1 (ground), tMs] */
  trail: [number, number, number, number][];
}

export interface AircraftData {
  now: number; // adsb.lol `now`, ms epoch
  aircraft: Aircraft[];
  keyed: boolean; // polled with an API key
  intervalMs: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** readsb/adsb.lol JSON → Aircraft[] (without trails). Drops entries without a position. */
export function normalizeAdsb(raw: any): { now: number; aircraft: Aircraft[] } {
  if (!raw || !Array.isArray(raw.ac)) throw new Error('adsb.lol: unexpected response');
  const now = num(raw.now) ?? Date.now();
  const out: Aircraft[] = [];
  for (const a of raw.ac) {
    const lat = num(a.lat), lon = num(a.lon);
    const hex = str(a.hex);
    if (lat === null || lon === null || !hex) continue;
    const ground = a.alt_baro === 'ground';
    const seenPos = num(a.seen_pos) ?? num(a.seen) ?? 0;
    if (seenPos > 60) continue; // position older than a minute at the receiver: not "live"
    if (typeof a.category === 'string' && /^C/.test(a.category)) continue; // C* = surface vehicles and obstacles, not aircraft
    out.push({
      hex: hex.toLowerCase(),
      flight: str(a.flight),
      reg: str(a.r),
      type: str(a.t),
      cat: str(a.category),
      lon: +lon.toFixed(6),
      lat: +lat.toFixed(6),
      ground,
      altBaro: ground ? null : num(a.alt_baro),
      altGeom: ground ? null : num(a.alt_geom),
      gs: num(a.gs),
      track: num(a.track),
      heading: num(a.true_heading) ?? num(a.mag_heading),
      vrate: num(a.baro_rate) ?? num(a.geom_rate),
      squawk: str(a.squawk),
      t: Math.round(now - seenPos * 1000),
      seen: Math.round(now - (num(a.seen) ?? seenPos) * 1000),
      trail: [],
    });
  }
  return { now, aircraft: out };
}

/** Attach each aircraft's earlier positions (kept across polls in `history`) and record the new ones. */
export function withTrails(list: Aircraft[], history: Map<string, Aircraft['trail']>, now: number): Aircraft[] {
  const seen = new Set<string>();
  for (const a of list) {
    seen.add(a.hex);
    const h = (history.get(a.hex) ?? []).filter((p) => now - p[3] <= TRAIL_KEEP_MS && p[3] < a.t);
    a.trail = h.slice(-TRAIL_MAX);
    h.push([a.lon, a.lat, a.ground ? -1 : (a.altGeom ?? a.altBaro ?? 0), a.t]);
    history.set(a.hex, h.slice(-TRAIL_MAX));
  }
  for (const [k, h] of history) if (!seen.has(k) && now - (h[h.length - 1]?.[3] ?? 0) > TRAIL_KEEP_MS) history.delete(k);
  return list;
}

const history = new Map<string, Aircraft['trail']>();
let blockedUntil = 0;

async function request(): Promise<any> {
  const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: 'application/json' };
  if (KEY) headers['x-api-key'] = KEY;
  const res = await fetch(URL_, { headers, signal: AbortSignal.timeout(20_000) });
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    blockedUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 30 * 60_000);
    throw new Error(`adsb.lol quota exceeded (429); pausing until ${new Date(blockedUntil).toISOString()}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from api.adsb.lol`);
  return res.json();
}

export const adsbAircraft: Connector<AircraftData> = {
  id: 'adsb-aircraft',
  intervalMs: INTERVAL,
  attribution: 'Aircraft: adsb.lol (ODbL 1.0)',
  async fetch() {
    if (Date.now() < blockedUntil) throw new Error(`adsb.lol quota pause until ${new Date(blockedUntil).toISOString()}`);
    let raw: any;
    try {
      raw = await request();
    } catch (e) {
      // the host sometimes resets connections: one retry after 5 s for network errors only (never for HTTP errors)
      if (e instanceof Error && /HTTP|quota/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 5000));
      raw = await request();
    }
    const { now, aircraft } = normalizeAdsb(raw);
    return { now, aircraft: withTrails(aircraft, history, now), keyed: !!KEY, intervalMs: INTERVAL };
  },
};

export default adsbAircraft;
