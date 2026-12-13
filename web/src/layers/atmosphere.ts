// Sky and weather atmosphere, driven by live data only:
//   /api/clouds  (DWD ICON via Open-Meteo, 5×5 grid: cloud cover by level, precipitation, weather code, wind)
//   /api/weather (DWD station observation via Bright Sky: the condition right now; optional, 404 is fine)
//   /api/radar   (DWD RADOLAN via Bright Sky: is it raining where the camera looks; optional)
// Renders: drifting cloud billboards + soft cloud shadows (deck.gl), falling rain/snow/sleet, mist and an overcast
// lid (2D canvas over the map), and lightning flashes in thunderstorms (DOM). When it is dry and clear, nothing shows.
// Also exposes weatherGrade() for the map style (grey/desaturate/fog/wet streets) and onLightning() for lighting.
import type maplibregl from 'maplibre-gl';
import type { Layer } from '@deck.gl/core';
import { getJSON, type LayerController, type LayerMeta, type WeatherNow } from '../core/types.ts';
import type { CloudCell, CloudsNow } from '../../../shared/clouds.ts';
import { sunPosition } from '../map/sun.ts';
import { cameraOf, toXY, type Cam } from './atmosphere/camera.ts';
import { CloudField, type Coverage, type CoverageAt } from './atmosphere/clouds.ts';
import { PrecipOverlay } from './atmosphere/precip.ts';
import { NEUTRAL_GRADE, describeWeather, precipKind, weatherGradeFrom, type Precipitation, type WeatherGrade } from './atmosphere/grade.ts';

export type { WeatherGrade, Precipitation };

/**
 * Dev-page only: force conditions to preview the effects. Production code never constructs one; the dev page
 * builds it from its URL and the HUD summary is prefixed with "Preview" whenever it is set. The debug hook
 * `window.__atmosphere.preview({...} | null)` sets or clears one at runtime (used to film the weather effects).
 */
export interface AtmospherePreview {
  label: string;
  kind?: Precipitation;
  rate?: number; // mm/h
  cover?: number; // %
  storm?: boolean;
  fog?: number; // 0..1
  /** Override the time of day used for cloud lighting. */
  date?: Date;
}

export interface AtmosphereOptions { preview?: AtmospherePreview }

/** A LayerController whose id is outside the LayerId union ('atmosphere'), plus the weather hooks. */
export interface AtmosphereController extends Omit<LayerController, 'id'> {
  id: 'atmosphere';
  /** Scene grade for applyTimeOfDay(map, date, grade). NEUTRAL_GRADE until data arrives. */
  weatherGrade(): WeatherGrade;
  /** Called every frame during a lightning flash with its level 0..1 (and once with 0 at the end). */
  onLightning(cb: (level: number) => void): () => void;
  /** Called when the grade changes (at most every couple of seconds). */
  onGradeChange(cb: (g: WeatherGrade) => void): () => void;
  destroy(): void;
  /** Debug/perf counters: cloud sprites and precipitation particles drawn in the last frame. */
  stats(): { sprites: number; shadows: number; particles: number };
}

type Envelope<T> = { updated: number | null; stale: boolean; error?: string | null; data: T | null };
interface RadarData { corners: [number, number][]; width: number; height: number; frames: { t: string; forecast: boolean; data: string }[] }

const CLOUD_POLL = 10 * 60_000, WEATHER_POLL = 5 * 60_000, RADAR_POLL = 5 * 60_000;
const DRIFT_SPEEDUP = 14; // clouds drift with the real wind, sped up so the motion is visible
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Rendering choice when a source gives total cover only: show it as low cloud with some mid-level texture. */
function levels(c: { low: number | null; mid: number | null; high: number | null; total: number | null }): Coverage {
  if (c.low === null && c.mid === null && c.high === null) {
    const t = (c.total ?? 0) / 100;
    return { low: t, mid: t * 0.5, high: 0 };
  }
  return { low: (c.low ?? 0) / 100, mid: (c.mid ?? 0) / 100, high: (c.high ?? 0) / 100 };
}

function coverageFn(cells: CloudCell[]): CoverageAt {
  if (!cells.length) return () => ({ low: 0, mid: 0, high: 0 });
  const xy = cells.map((c) => toXY(c.lon, c.lat));
  const lv = cells.map(levels);
  if (cells.length === 1) return () => lv[0];
  return (x, y) => {
    let w = 0, low = 0, mid = 0, high = 0;
    for (let k = 0; k < xy.length; k++) {
      const d2 = (x - xy[k][0]) ** 2 + (y - xy[k][1]) ** 2 + 4e6; // soften within ~2 km
      const wk = 1 / d2;
      w += wk; low += lv[k].low * wk; mid += lv[k].mid * wk; high += lv[k].high * wk;
    }
    return { low: low / w, mid: mid / w, high: high / w };
  };
}

function nearest(cells: CloudCell[], x: number, y: number): CloudCell | null {
  let best: CloudCell | null = null, bd = Infinity;
  for (const c of cells) { const [cx, cy] = toXY(c.lon, c.lat); const d = (cx - x) ** 2 + (cy - y) ** 2; if (d < bd) { bd = d; best = c; } }
  return best;
}

function idwTotal(cells: CloudCell[], x: number, y: number): number | null {
  let w = 0, s = 0;
  for (const c of cells) {
    if (c.total === null) continue;
    const [cx, cy] = toXY(c.lon, c.lat);
    const wk = 1 / ((cx - x) ** 2 + (cy - y) ** 2 + 4e6);
    w += wk; s += c.total * wk;
  }
  return w ? s / w : null;
}

/** Latest observed radar frame, decoded once; sample() gives mm/h at a point. */
class RadarSampler {
  private grid: Uint8Array | null = null;
  private meta: RadarData | null = null;
  t = 0;
  set(r: RadarData | null) {
    this.grid = null; this.meta = null;
    if (!r?.frames?.length || !r.corners || r.corners.length < 4) return;
    const now = Date.now();
    const past = r.frames.filter((f) => !f.forecast && Date.parse(f.t) <= now + 60_000);
    const f = past.length ? past[past.length - 1] : null;
    if (!f || now - Date.parse(f.t) > 25 * 60_000) return; // too old to say it rains "now"
    const bin = atob(f.data), g = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) g[k] = bin.charCodeAt(k);
    this.grid = g; this.meta = r; this.t = Date.parse(f.t);
  }
  /** mm/h at lon/lat (max over a 3×3 km neighbourhood), or null if no radar. */
  sample(lon: number, lat: number): number | null {
    if (!this.grid || !this.meta) return null;
    const [nw, ne, , sw] = this.meta.corners.map(([a, b]) => toXY(a, b));
    const [px, py] = toXY(lon, lat);
    const e1 = [ne[0] - nw[0], ne[1] - nw[1]], e2 = [sw[0] - nw[0], sw[1] - nw[1]], q = [px - nw[0], py - nw[1]];
    const det = e1[0] * e2[1] - e1[1] * e2[0];
    if (!det) return null;
    const u = (q[0] * e2[1] - q[1] * e2[0]) / det, v = (e1[0] * q[1] - e1[1] * q[0]) / det;
    const { width: W, height: H } = this.meta;
    const cx = Math.floor(u * W), cy = Math.floor(v * H);
    if (cx < 0 || cy < 0 || cx >= W || cy >= H) return null;
    let m = 0;
    for (let y = Math.max(0, cy - 1); y <= Math.min(H - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(W - 1, cx + 1); x++) m = Math.max(m, this.grid[y * W + x]);
    return m * 0.12; // Bright Sky precipitation_5 is in 0.01 mm per 5 min → mm/h
  }
}

export function createAtmosphere(opts: AtmosphereOptions = {}): AtmosphereController {
  let preview = opts.preview;
  let map: maplibregl.Map | null = null;
  let clouds: Envelope<CloudsNow> | null = null;
  let weather: Envelope<WeatherNow> | null = null;
  let weatherMissing = false;
  const radar = new RadarSampler();
  let coverAt: CoverageAt = () => ({ low: 0, mid: 0, high: 0 });
  const field = new CloudField();
  let overlay: PrecipOverlay | null = null;
  const timers: number[] = [];
  const gradeCbs = new Set<(g: WeatherGrade) => void>();
  const pendingLightning = new Set<(level: number) => void>();

  // Derived state, refreshed ~2×/s from the view centre.
  let grade: WeatherGrade = NEUTRAL_GRADE;
  let kind: Precipitation = 'none', rate = 0, cover: number | null = null, code: number | null = null;
  let windKmh: number | null = null, windDir: number | null = null;
  let stateAt = 0, gradeKey = '';
  const t0 = performance.now();

  const ctl: AtmosphereController = {
    id: 'atmosphere',
    label: 'Sky & weather',
    visible: true,

    start(m) {
      map = m;
      overlay = new PrecipOverlay(m.getContainer());
      overlay.visible = ctl.visible;
      pendingLightning.forEach((cb) => overlay!.onLightning(cb));
      pendingLightning.clear();
      const loadClouds = async () => {
        try { clouds = await getJSON<Envelope<CloudsNow>>('/api/clouds'); coverAt = coverageFn(clouds.data?.grid ?? []); stateAt = 0; }
        catch (e) { clouds = { updated: clouds?.updated ?? null, stale: true, error: String(e instanceof Error ? e.message : e), data: clouds?.data ?? null }; }
      };
      const loadWeather = async () => {
        if (weatherMissing) return;
        try { weather = await getJSON<Envelope<WeatherNow>>('/api/weather'); stateAt = 0; }
        catch (e) { if (/HTTP 404/.test(String(e))) weatherMissing = true; }
      };
      const loadRadar = async () => {
        try { const r = await getJSON<Envelope<RadarData>>('/api/radar'); radar.set(r.data); stateAt = 0; } catch { /* optional */ }
      };
      void loadClouds(); void loadWeather(); void loadRadar();
      timers.push(window.setInterval(loadClouds, CLOUD_POLL), window.setInterval(loadWeather, WEATHER_POLL), window.setInterval(loadRadar, RADAR_POLL));
    },

    setVisible(v) {
      ctl.visible = v;
      if (overlay) {
        overlay.visible = v;
        if (!v && map) overlay.update({ cam: cameraOf(map), kind: 'none', rate: 0, windX: 0, windY: 0, overcast: 0, fog: 0, storm: false, day: 1 }, performance.now());
      }
    },

    deckLayers(nowMs: number): Layer[] {
      if (!map || !overlay) return [];
      const cam = cameraOf(map);
      const now = preview?.date ?? new Date(nowMs);
      if (performance.now() - stateAt > 500) { refreshState(cam); stateAt = performance.now(); }
      const sun = sunPosition(now);
      const day = Math.max(0, Math.min(1, (sun.altitude + 6) / 14));
      // Wind blows FROM windDir: drift towards windDir + 180°.
      const toward = (((windDir ?? 0) + 180) * Math.PI) / 180, ms = (windKmh ?? 0) / 3.6;
      const wx = Math.sin(toward) * ms, wy = Math.cos(toward) * ms;
      field.update({ cam, tSec: (performance.now() - t0) / 1000, windX: wx * DRIFT_SPEEDUP, windY: wy * DRIFT_SPEEDUP, coverAt, sunAlt: sun.altitude, sunAz: sun.azimuth, overcast: grade.overcast });
      overlay.update({ cam, kind, rate, windX: wx, windY: wy, overcast: grade.overcast, fog: grade.fog, storm: grade.storm, day }, performance.now());
      return field.layers();
    },

    meta(): LayerMeta {
      const w = clouds?.data?.wind;
      const stats: Record<string, string> = {};
      if (cover !== null) stats.Clouds = `${Math.round(cover)}%`;
      if (kind !== 'none') stats[kind === 'snow' ? 'Snow' : kind === 'sleet' ? 'Sleet' : 'Rain'] = `${rate < 1 ? rate.toFixed(1) : Math.round(rate)} mm/h`;
      const ws = w?.speed ?? weather?.data?.windSpeed ?? null, wd = w?.dir ?? weather?.data?.windDirection ?? null;
      if (ws !== null) stats.Wind = `${Math.round(ws)} km/h${wd !== null ? ' ' + COMPASS[Math.round(wd / 45) % 8] : ''}`;
      const summary = clouds?.data || weather?.data || preview ? describeWeather(cover, kind, rate, grade.storm, grade.fog, code) : 'Waiting for weather data';
      return {
        updated: clouds?.updated ?? weather?.updated ?? null,
        stale: clouds ? clouds.stale : true,
        error: clouds?.error ?? null,
        summary: preview ? `Preview (${preview.label}): ${summary}` : summary,
        stats,
      };
    },

    weatherGrade: () => grade,
    onLightning(cb) {
      if (overlay) return overlay.onLightning(cb);
      pendingLightning.add(cb);
      return () => pendingLightning.delete(cb);
    },
    onGradeChange(cb) { gradeCbs.add(cb); return () => gradeCbs.delete(cb); },
    stats: () => ({ sprites: field.count, shadows: field.shadowCount, particles: overlay?.drawn ?? 0 }),
    destroy() { timers.forEach(clearInterval); overlay?.destroy(); overlay = null; map = null; },
  };

  (globalThis as { __atmosphere?: unknown }).__atmosphere = {
    preview(p: AtmospherePreview | null) { preview = p ?? undefined; stateAt = 0; },
  };

  function refreshState(cam: Cam) {
    const cells = clouds?.data?.grid ?? [];
    const lonlat = map!.getCenter();
    const near = nearest(cells, cam.cx, cam.cy);
    const obs = weather?.data ?? null;
    cover = idwTotal(cells, cam.cx, cam.cy) ?? obs?.cloudCover ?? null;
    code = near?.code ?? null;
    const condition = obs?.condition ?? null;
    windKmh = clouds?.data?.wind.speed ?? obs?.windSpeed ?? null;
    windDir = clouds?.data?.wind.dir ?? obs?.windDirection ?? null;
    if (!cells.length && obs?.cloudCover != null) coverAt = coverageFn([{ lon: 13.405, lat: 52.52, low: null, mid: null, high: null, total: obs.cloudCover, precip: null, snow: null, code: null, visibility: null }]);

    const radarRate = radar.sample(lonlat.lng, lonlat.lat);
    const modelRate = near?.precip == null ? null : clouds?.data?.source === 'open-meteo' ? near.precip * 4 : near.precip; // 15-min sums → mm/h
    const stationRate = obs?.precipitation ?? null;
    kind = precipKind(condition, code);
    // Radar sees precipitation the observation/model doesn't report: pick its type from the temperature, and tell
    // the grade (below) about it too, so the map gets wet/snowy streets to match the falling particles.
    let derived = false;
    if (kind === 'none' && radarRate !== null && radarRate >= 0.3) {
      const t = obs?.temperature ?? null;
      kind = t === null ? 'rain' : t <= 0.5 ? 'snow' : t <= 2.5 ? 'sleet' : 'rain';
      derived = true;
    }
    // Radar where the camera looks wins, but light snow often slips under the radar: while the station reports
    // precipitation falling, don't let a radar "0" turn it into a token drizzle.
    rate = radarRate ?? stationRate ?? modelRate ?? 0;
    if (kind !== 'none') rate = Math.max(rate, stationRate ?? 0, 0.15);
    const visibility = obs && (obs as any).visibility != null ? (obs as any).visibility as number : near?.visibility ?? null;

    if (preview) {
      if (preview.cover !== undefined) {
        cover = preview.cover;
        const c = preview.cover / 100;
        coverAt = () => ({ low: c, mid: c * 0.6, high: c * 0.4 });
      }
      if (preview.kind !== undefined) kind = preview.kind;
      if (preview.rate !== undefined) rate = preview.rate;
    }
    const pk = preview?.kind;
    let g = pk !== undefined
      ? weatherGradeFrom({ cover, code: null, condition: pk === 'none' ? 'dry' : pk, precipRate: rate, visibility: null })
      : weatherGradeFrom({ cover, code, condition: derived ? kind : condition, precipRate: rate, visibility });
    if (preview?.storm !== undefined) g = { ...g, storm: preview.storm, overcast: preview.storm ? 1 : g.overcast };
    if (preview?.fog !== undefined) g = { ...g, fog: preview.fog };
    grade = g;
    const key = JSON.stringify(g);
    if (key !== gradeKey) { gradeKey = key; gradeCbs.forEach((cb) => cb(g)); }
  }

  return ctl;
}
