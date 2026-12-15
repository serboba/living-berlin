// EV charging stations in Berlin from OpenStreetMap (amenity=charging_station): where they are, who runs them, how many
// cars can charge at once, which plugs and how fast. One Overpass query per day, cached on disk (see _city.ts).
// Served at /api/feeds/osm-charging. Live free/occupied status is not open data in Berlin, so this is the network,
// not its occupancy.
import { USER_AGENT, type Connector } from '../core/connector.ts';
import { BBOX, DAY_MS, HOUR_MS, OVERPASS_URL, inBBox, readCache, writeCache } from './_city.ts';

/** [lon, lat, name, operator, capacity (0 = unknown), plugs ("Type 2, CCS"), max kW (0 = unknown), fee (1 yes, 0 free, -1 unknown), access, OSM id] */
export type ChargePoint = [number, number, string, string, number, string, number, number, string, string];
export interface ChargingData { osmBase: string | null; fetchedAt: number; source: string; points: ChargePoint[] }

const QUERY = `[out:json][timeout:120][bbox:${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}];
nwr["amenity"="charging_station"];
out center tags;`;

const PLUGS: [RegExp, string][] = [
  [/^socket:(type2_combo|ccs)$/, 'CCS'], [/^socket:type2(_cable)?$/, 'Type 2'], [/^socket:chademo$/, 'CHAdeMO'],
  [/^socket:tesla_supercharger(_ccs)?$/, 'Tesla'], [/^socket:(schuko|typee)$/, 'Schuko'], [/^socket:type1(_combo)?$/, 'Type 1'],
];

/** "150 kW", "22 kW;11 kW", "22000 W" → kW */
function kw(v: string | undefined): number {
  if (!v) return 0;
  let best = 0;
  for (const part of v.split(/[;,]/)) {
    const m = /([\d.]+)\s*(kw|w|kva)?/i.exec(part.trim()); if (!m) continue;
    let n = parseFloat(m[1]); if (/^w$/i.test(m[2] ?? '') || (!m[2] && n > 1000)) n /= 1000;
    if (n > best && n < 1000) best = n;
  }
  return Math.round(best);
}

export function normalise(e: { type: string; id: number; tags: Record<string, string> }, lon: number, lat: number): ChargePoint | null {
  const t = e.tags;
  // bicycle-only chargers are not for cars
  if ((t.bicycle === 'yes' || t.bicycle === 'designated') && t.motorcar !== 'yes' && t.car !== 'yes') return null;
  if (t.access === 'private' || t.access === 'no') return null;
  const plugs = new Set<string>(); let maxKw = kw(t['charging_station:output']) || kw(t.maxpower) || kw(t.output);
  for (const [k, v] of Object.entries(t)) {
    for (const [re, name] of PLUGS) if (re.test(k) && v !== 'no' && v !== '0') plugs.add(name);
    if (/^socket:[^:]+:output$/.test(k)) maxKw = Math.max(maxKw, kw(v));
  }
  const fee = t.fee === 'yes' ? 1 : t.fee === 'no' ? 0 : -1;
  const name = t.name || (t.brand && t.brand !== t.operator ? t.brand : '') || '';
  return [+lon.toFixed(5), +lat.toFixed(5), name, t.operator || t.brand || t.network || '', parseInt(t.capacity ?? '', 10) || 0, [...plugs].join(', '), maxKw, fee, t.access && t.access !== 'yes' ? t.access : '', `${e.type[0]}${e.id}`];
}

const CACHE = 'city-charging.json';
let last: ChargingData | null = null, inflight: Promise<ChargingData> | null = null;

async function query(): Promise<ChargingData> {
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'user-agent': USER_AGENT, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'data=' + encodeURIComponent(QUERY),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(OVERPASS_URL).host}`);
  const j = (await res.json()) as { osm3s?: { timestamp_osm_base?: string }; elements?: any[]; remark?: string };
  if (!Array.isArray(j.elements)) throw new Error('Overpass: no elements');
  const points: ChargePoint[] = [];
  for (const e of j.elements) {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !inBBox(lon, lat) || !e.tags) continue;
    const p = normalise(e, lon, lat); if (p) points.push(p);
  }
  if (points.length < 200) throw new Error(`Overpass: only ${points.length} charging stations, refusing a partial snapshot`);
  return { osmBase: j.osm3s?.timestamp_osm_base ?? null, fetchedAt: Date.now(), source: new URL(OVERPASS_URL).host, points };
}

export function fetchCharging(): Promise<ChargingData> {
  if (last && Date.now() - last.fetchedAt < DAY_MS) return Promise.resolve(last);
  if (!last) { const c = readCache<ChargingData>(CACHE); if (c?.data?.points?.length) { last = c.data; if (Date.now() - last.fetchedAt < DAY_MS) return Promise.resolve(last); } }
  inflight ??= query()
    .then((d) => { last = d; writeCache(CACHE, d, d.fetchedAt); console.log(`[osm-charging] ${d.points.length} charging stations (OSM ${d.osmBase})`); return d; })
    .catch((e) => { if (last) { console.warn(`[osm-charging] refresh failed, keeping the snapshot: ${e.message ?? e}`); return last; } throw e; })
    .finally(() => { inflight = null; });
  return inflight;
}

const charging: Connector<ChargingData> = {
  id: 'osm-charging',
  intervalMs: HOUR_MS,
  attribution: 'EV charging stations: © OpenStreetMap contributors (ODbL), via Overpass API',
  fetch: fetchCharging,
};

export default charging;
