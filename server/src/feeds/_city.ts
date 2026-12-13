// Helpers shared by the "City" feeds (city-food, city-markets, city-landmarks): Berlin wall-clock time, a small disk
// cache under DATA_DIR, the daily OpenStreetMap snapshot (one Overpass query serves food and markets) and opening-hours
// evaluation with the `opening_hours` package. Files starting with "_" are not loaded as connectors.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpeningHours from 'opening_hours';
import { USER_AGENT } from '../core/connector.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
/** Berlin bbox (CLAUDE.md §3). */
export const BBOX = { west: 13.08, south: 52.34, east: 13.76, north: 52.68 };
export const inBBox = (lon: number, lat: number) => lon >= BBOX.west && lon <= BBOX.east && lat >= BBOX.south && lat <= BBOX.north;

// ---------------------------------------------------------------------------------------------------------------------
// Disk cache

export function readCache<T>(name: string): { at: number; data: T } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
    return raw && typeof raw.at === 'number' ? raw : null;
  } catch {
    return null;
  }
}

export function writeCache(name: string, data: unknown, at = Date.now()) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = path.join(DATA_DIR, name);
    fs.writeFileSync(file + '.tmp', JSON.stringify({ at, data }));
    fs.renameSync(file + '.tmp', file);
  } catch (e) {
    console.warn(`[city] could not write cache ${name}:`, e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Berlin wall-clock time (the server may run in UTC)

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface BerlinParts { y: number; mo: number; d: number; h: number; mi: number; wd: number }
export function berlinParts(epoch: number): BerlinParts {
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(epoch))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: WD[p.weekday] ?? 0 };
}

function offsetMin(epoch: number): number {
  const p = berlinParts(epoch);
  return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(epoch / 60_000) * 60_000) / 60_000);
}

/** Epoch ms of a Berlin wall-clock time (minutes may exceed 24 h; they roll over like Date.UTC). */
export function berlinToEpoch(y: number, mo: number, d: number, minutes = 0): number {
  const guess = Date.UTC(y, mo - 1, d, 0, minutes);
  let t = guess - offsetMin(guess) * 60_000;
  const off2 = offsetMin(t);
  if (guess - off2 * 60_000 !== t) t = guess - off2 * 60_000;
  return t;
}

/** Epoch ms of Berlin midnight starting the day that contains `epoch`. */
export function berlinMidnight(epoch: number): number {
  const p = berlinParts(epoch);
  return berlinToEpoch(p.y, p.mo, p.d, 0);
}

export const isoDate = (y: number, mo: number, d: number) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
export function berlinIsoDate(epoch: number): string {
  const p = berlinParts(epoch);
  return isoDate(p.y, p.mo, p.d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening hours → open intervals in a time window

/**
 * Hours window shared by the food and market feeds: from Berlin midnight today for WINDOW_DAYS days. Intervals are
 * sent as minute offsets from `base`, flat [start, end, flag, start, end, flag, ...] with flag 0 = open,
 * 1 = open per the source but uncertain ("unknown" in OSM terms, or a market text without a closing time).
 */
export const WINDOW_DAYS = 3;
export interface HoursWindow { base: number; until: number; day: string }
export function hoursWindow(now = Date.now()): HoursWindow {
  const base = berlinMidnight(now);
  const p = berlinParts(now);
  return { base, until: berlinToEpoch(p.y, p.mo, p.d, WINDOW_DAYS * 1440), day: berlinIsoDate(now) };
}

const NOMINATIM = { lat: 52.52, lon: 13.405, address: { country_code: 'de', state: 'Berlin' } };

/**
 * Evaluate OSM `opening_hours` strings over the window. The library reads local Date fields, so it is fed "fake" local
 * dates that carry Berlin wall-clock fields; results are converted back with berlinToEpoch. Unparseable → null.
 */
export function osmIntervals(values: string[], w: HoursWindow): (number[] | null)[] {
  const p = berlinParts(w.base);
  const from = new Date(p.y, p.mo - 1, p.d, 0, 0);
  const to = new Date(p.y, p.mo - 1, p.d + WINDOW_DAYS, 0, 0);
  const toEpoch = (d: Date) => berlinToEpoch(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours() * 60 + d.getMinutes());
  return values.map((v) => {
    try {
      const oh = new OpeningHours(v, NOMINATIM as any);
      const out: number[] = [];
      for (const [a, b, unknown] of oh.getOpenIntervals(from, to) as [Date, Date, boolean, string | undefined][]) {
        const s = Math.round((toEpoch(a) - w.base) / 60_000);
        const e = Math.round((toEpoch(b) - w.base) / 60_000);
        if (e > s) out.push(s, e, unknown ? 1 : 0);
      }
      return out;
    } catch {
      return null;
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Daily OpenStreetMap snapshot (Overpass): food & drink + marketplaces in the Berlin bbox

/** Public Overpass mirror run by VK (OSM wiki: "no request limitations"). Override with OVERPASS_URL. */
export const OVERPASS_URL = process.env.OVERPASS_URL || 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
const OSM_CACHE = 'city-osm.json';

export interface OsmPoi { id: string; lon: number; lat: number; tags: Record<string, string> }
export interface OsmSnapshot { osmBase: string | null; fetchedAt: number; source: string; food: OsmPoi[]; markets: OsmPoi[] }

const QUERY = `[out:json][timeout:180][bbox:${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}];
(
  nwr["amenity"~"^(restaurant|cafe|bar|pub|fast_food|biergarten|ice_cream|marketplace)$"];
  nwr["shop"~"^(bakery|kiosk|convenience)$"];
);
out center tags;`;

const KEEP_TAGS = ['amenity', 'shop', 'name', 'brand', 'cuisine', 'opening_hours', 'website', 'contact:website', 'loc_name', 'official_name', 'addr:street', 'addr:housenumber', 'diet:vegan', 'diet:vegetarian', 'outdoor_seating'];

async function fetchOverpass(): Promise<OsmSnapshot> {
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(QUERY),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(OVERPASS_URL).host}`);
  const j = (await res.json()) as { osm3s?: { timestamp_osm_base?: string }; elements?: any[]; remark?: string };
  if (!Array.isArray(j.elements)) throw new Error('Overpass: no elements');
  if (j.remark && /error|timed out|runtime/i.test(j.remark)) throw new Error(`Overpass: ${j.remark.slice(0, 160)}`);
  const food: OsmPoi[] = [];
  const markets: OsmPoi[] = [];
  for (const e of j.elements) {
    const lat = e.lat ?? e.center?.lat;
    const lon = e.lon ?? e.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !inBBox(lon, lat) || !e.tags) continue;
    const tags: Record<string, string> = {};
    for (const k of KEEP_TAGS) if (e.tags[k]) tags[k] = String(e.tags[k]);
    const poi = { id: `${String(e.type)[0]}${e.id}`, lon: +lon.toFixed(6), lat: +lat.toFixed(6), tags };
    (tags.amenity === 'marketplace' ? markets : food).push(poi);
  }
  if (food.length < 1000) throw new Error(`Overpass: only ${food.length} food places, refusing a partial snapshot`);
  return { osmBase: j.osm3s?.timestamp_osm_base ?? null, fetchedAt: Date.now(), source: new URL(OVERPASS_URL).host, food, markets };
}

let snapshot: OsmSnapshot | null = null;
let inflight: Promise<OsmSnapshot> | null = null;

/**
 * The OSM snapshot, refreshed at most once per 24 h (shared by both connectors, cached on disk so restarts don't
 * re-query). If a refresh fails, the previous snapshot is kept (its osmBase tells its age); with none, it throws.
 */
export function osmSnapshot(): Promise<OsmSnapshot> {
  if (snapshot && Date.now() - snapshot.fetchedAt < DAY_MS) return Promise.resolve(snapshot);
  if (!snapshot) {
    const c = readCache<OsmSnapshot>(OSM_CACHE);
    if (c?.data?.food?.length) {
      snapshot = c.data;
      if (Date.now() - snapshot.fetchedAt < DAY_MS) return Promise.resolve(snapshot);
    }
  }
  inflight ??= fetchOverpass()
    .then((s) => {
      snapshot = s;
      writeCache(OSM_CACHE, s, s.fetchedAt);
      console.log(`[city] Overpass snapshot: ${s.food.length} food places, ${s.markets.length} markets (OSM ${s.osmBase})`);
      return s;
    })
    .catch((e) => {
      if (snapshot) {
        console.warn(`[city] Overpass refresh failed, keeping snapshot from ${new Date(snapshot.fetchedAt).toISOString()}: ${e.message ?? e}`);
        return snapshot;
      }
      throw e;
    })
    .finally(() => { inflight = null; });
  return inflight;
}
