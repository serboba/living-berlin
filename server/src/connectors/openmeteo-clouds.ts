// Clouds and sky over Berlin: DWD ICON model via Open-Meteo, on a coarse 5×5 grid (one request per hour).
// https://open-meteo.com/en/docs/dwd-api  ·  Data licence: CC BY 4.0 (https://open-meteo.com/en/licence)
//
// Fallback (still real, never invented): if Open-Meteo refuses (e.g. its free per-IP daily limit, HTTP 429), the
// grid is filled from DWD station observations via Bright Sky (/current_weather at a few points around the city).
// Those give total cloud cover only, so `low`/`mid`/`high` are null and `source` says "brightsky".
import { getJson, USER_AGENT, type Connector } from '../core/connector.ts';
import type { CloudCell, CloudsNow } from '../../../shared/clouds.ts';
import { BERLIN_BBOX, CLOUD_GRID_N, conditionToWmo } from '../../../shared/clouds.ts';

export type { CloudCell, CloudsNow };

const CURRENT = [
  'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'precipitation', 'rain', 'snowfall',
  'weather_code', 'visibility', 'wind_speed_10m', 'wind_direction_10m',
].join(',');

/** The grid points, row-major from the south-west corner. */
export function gridPoints(n = CLOUD_GRID_N): [number, number][] {
  const [w, s, e, nn] = BERLIN_BBOX;
  const pts: [number, number][] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    pts.push([+(w + ((e - w) * i) / (n - 1)).toFixed(4), +(s + ((nn - s) * j) / (n - 1)).toFixed(4)]);
  }
  return pts;
}

export function openMeteoUrl(pts = gridPoints()): string {
  const lat = pts.map((p) => p[1]).join(',');
  const lon = pts.map((p) => p[0]).join(',');
  return `https://api.open-meteo.com/v1/dwd-icon?latitude=${lat}&longitude=${lon}&current=${CURRENT}&wind_speed_unit=kmh&timezone=GMT`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Circular mean of directions (degrees), weighted by speed. */
function meanDir(dirs: { dir: number; w: number }[]): number | null {
  let x = 0, y = 0;
  for (const d of dirs) { x += Math.cos((d.dir * Math.PI) / 180) * d.w; y += Math.sin((d.dir * Math.PI) / 180) * d.w; }
  if (!x && !y) return dirs.length ? dirs[0].dir : null;
  return Math.round((((Math.atan2(y, x) * 180) / Math.PI) % 360 + 360) % 360);
}

function windOf(cells: { speed: number | null; dir: number | null }[]): CloudsNow['wind'] {
  const ok = cells.filter((c): c is { speed: number; dir: number } => c.speed !== null && c.dir !== null);
  if (!ok.length) return { speed: null, dir: null };
  const speed = ok.reduce((a, c) => a + c.speed, 0) / ok.length;
  return { speed: Math.round(speed * 10) / 10, dir: meanDir(ok.map((c) => ({ dir: c.dir, w: Math.max(0.1, c.speed) }))) };
}

/**
 * Normalise an Open-Meteo response (one object for one location, an array for several) into CloudsNow.
 * Throws if there is no usable `current` block.
 */
export function normalizeOpenMeteo(j: unknown, pts?: [number, number][]): CloudsNow {
  const arr: any[] = Array.isArray(j) ? j : [j];
  if (!arr.length || !arr.every((o) => o && typeof o === 'object' && o.current && typeof o.current.time === 'string')) {
    throw new Error('Open-Meteo: no current data in response');
  }
  const winds: { speed: number | null; dir: number | null }[] = [];
  const grid: CloudCell[] = arr.map((o, k) => {
    const c = o.current;
    winds.push({ speed: num(c.wind_speed_10m), dir: num(c.wind_direction_10m) });
    // Use the requested point (Open-Meteo snaps to the model cell centre; the request point keeps the grid regular).
    const lon = pts?.[k]?.[0] ?? num(o.longitude) ?? 0;
    const lat = pts?.[k]?.[1] ?? num(o.latitude) ?? 0;
    return {
      lon, lat,
      low: num(c.cloud_cover_low), mid: num(c.cloud_cover_mid), high: num(c.cloud_cover_high), total: num(c.cloud_cover),
      precip: num(c.precipitation), snow: num(c.snowfall), code: num(c.weather_code), visibility: num(c.visibility),
    };
  });
  // Open-Meteo `current` times are UTC without a zone suffix when timezone=GMT.
  const t0 = arr[0].current.time as string;
  const t = new Date(/Z|[+-]\d\d:?\d\d$/.test(t0) ? t0 : `${t0}Z`).toISOString();
  return { t, source: 'open-meteo', grid, wind: windOf(winds) };
}

// ---- Fallback: DWD station observations via Bright Sky --------------------------------------------------------

/** Points to ask Bright Sky for: centre and four quadrants; the nearest station answers each. */
const BS_POINTS: [number, number][] = [[13.405, 52.52], [13.15, 52.62], [13.65, 52.62], [13.15, 52.40], [13.65, 52.40]];

/** Normalise several Bright Sky /current_weather responses (one per point) into CloudsNow. Throws if none usable. */
export function normalizeBrightSky(responses: unknown[]): CloudsNow {
  const seen = new Set<number>();
  const winds: { speed: number | null; dir: number | null }[] = [];
  const grid: CloudCell[] = [];
  let latest = 0;
  for (const r of responses as any[]) {
    const w = r?.weather;
    if (!w || typeof w.timestamp !== 'string') continue;
    const src = Array.isArray(r.sources) ? r.sources.find((s: any) => s?.id === w.source_id) ?? r.sources[0] : null;
    const id = num(src?.id) ?? num(w.source_id);
    if (id !== null && seen.has(id)) continue;
    if (id !== null) seen.add(id);
    const lon = num(src?.lon), lat = num(src?.lat);
    if (lon === null || lat === null) continue;
    const precip = num(w.precipitation_60) ?? num(w.precipitation_30) ?? num(w.precipitation_10);
    const code = conditionToWmo(typeof w.condition === 'string' ? w.condition : null, num(w.cloud_cover), precip);
    winds.push({ speed: num(w.wind_speed_10) ?? num(w.wind_speed_60), dir: num(w.wind_direction_10) ?? num(w.wind_direction_60) });
    grid.push({
      lon, lat, low: null, mid: null, high: null, total: num(w.cloud_cover), precip,
      snow: null, // stations report precipitation, not snowfall depth; the condition/code says it is snow
      code, visibility: num(w.visibility),
    });
    latest = Math.max(latest, Date.parse(w.timestamp));
  }
  if (!grid.length) throw new Error('Bright Sky: no observations');
  return { t: new Date(latest).toISOString(), source: 'brightsky', grid, wind: windOf(winds) };
}

// ---- Connector ---------------------------------------------------------------------------------------------

let openMeteoBlockedUntil = 0;

async function fetchOpenMeteo(): Promise<CloudsNow> {
  const pts = gridPoints();
  const res = await fetch(openMeteoUrl(pts), { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 429) {
    const ra = Number(res.headers.get('retry-after'));
    openMeteoBlockedUntil = Date.now() + (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 86_400) * 1000 : 3_600_000);
    throw new Error('HTTP 429 from api.open-meteo.com (rate limit)');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from api.open-meteo.com`);
  return normalizeOpenMeteo(await res.json(), pts);
}

async function fetchBrightSky(): Promise<CloudsNow> {
  const rs = await Promise.allSettled(BS_POINTS.map(([lon, lat]) => getJson(`https://api.brightsky.dev/current_weather?lat=${lat}&lon=${lon}`)));
  return normalizeBrightSky(rs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
}

export const openMeteoClouds: Connector<CloudsNow> = {
  id: 'openmeteo-clouds',
  intervalMs: 60 * 60_000,
  attribution: 'Cloud forecasts: Open-Meteo.com, DWD ICON model (CC BY 4.0)',
  async fetch() {
    let why = 'rate-limited';
    if (Date.now() >= openMeteoBlockedUntil) {
      try { return await fetchOpenMeteo(); } catch (e) { why = e instanceof Error ? e.message : String(e); }
    }
    console.warn(`[openmeteo-clouds] Open-Meteo unavailable (${why}); using DWD station observations via Bright Sky`);
    return fetchBrightSky();
  },
};
