// Public transport layer: the network drawn as glowing lines in the official BVG / S-Bahn colours, and every
// running vehicle as a small oriented 3D model with a short light trail and a delay halo.
//
// Data: GET /api/transit/vehicles every 5 s (each vehicle at t0 and t0 + 6 s, interpolated here every frame),
// /api/transit/routes and /api/transit/lines when the timetable version changes, /api/transit/lines?modes=bus once
// the map is zoomed in, and /api/transit/trip/:key for the selected vehicle.
//
// Performance: vehicle attributes live in typed arrays that are refilled in place every frame and handed to deck.gl
// as binary attributes (no per-frame object arrays, no accessor calls). Trails are a TripsLayer whose data changes
// only with a new snapshot; the per-frame head position comes from `currentTime` on the GPU.

import type { Layer, PickingInfo } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer, type PathLayerProps } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { TripsLayer } from '@deck.gl/geo-layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type maplibregl from 'maplibre-gl';
import { transitApi } from '../transit/client.ts';
import { type LayerController, type LayerMeta, type Selection } from '../core/types.ts';
import { focusView, type FocusId } from '../core/focus.ts';
import {
  MODE_LABEL, TRAM_COLOR, BUS_COLOR, FERRY_COLOR, RAIL_COLOR,
  type Mode, type VehicleRow, type RoutesResponse, type LinesResponse, type TransitLine, type TripDetail,
} from '../../../shared/transit.ts';

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

// ---------- constants ----------

const POLL_MS = 5_000;
const BLEND_S = 1.2; // position blend after a new snapshot
const TURN_S = 0.8; // heading blend
const FADE_S = 0.6; // appear / disappear
const TRAIL_S = 28; // trail length in seconds of travel
const BUS_LINES_ZOOM = 15;

/** Real-world sizes (m) and the minimum on-screen size (px) so vehicles stay readable when zoomed out. */
const SPEC: Record<Mode, { len: number; wid: number; hgt: number; minLen: number; minWid: number; z: number }> = {
  rail: { len: 120, wid: 2.9, hgt: 4.4, minLen: 30, minWid: 8, z: 0.6 },
  sbahn: { len: 110, wid: 3.1, hgt: 3.6, minLen: 28, minWid: 8, z: 0.6 },
  ubahn: { len: 98, wid: 2.7, hgt: 3.3, minLen: 26, minWid: 7.5, z: 0.5 },
  tram: { len: 38, wid: 2.4, hgt: 3.4, minLen: 17, minWid: 7, z: 0.4 },
  bus: { len: 15, wid: 2.55, hgt: 3.1, minLen: 11, minWid: 6, z: 0.4 },
  ferry: { len: 25, wid: 6, hgt: 2.6, minLen: 14, minWid: 7, z: 0.2 },
};

/** Representative colour per mode for the legend (BVG/VBB product colours). */
const MODE_SWATCH: Record<Mode, string> = {
  ubahn: '#115D91', sbahn: '#008D4F', tram: TRAM_COLOR, bus: BUS_COLOR, ferry: FERRY_COLOR, rail: RAIL_COLOR,
};
const MODE_ORDER: Mode[] = ['sbahn', 'ubahn', 'tram', 'bus', 'rail', 'ferry'];
/** What a focus view calls its vehicles in the HUD summary ("312 buses"). */
const FOCUS_NOUN: Partial<Record<FocusId, string>> = { bus: 'buses', tram: 'trams', ubahn: 'U-Bahn trains', sbahn: 'trains' };
/** Focus views draw vehicles this much larger (minimum on-screen size). */
const FOCUS_GROW = 1.7;

const DELAY_OK: RGB = [190, 255, 215]; // pale mint rim: on time, and a crisp outline on any base map
const DELAY_WARN: RGB = [255, 179, 0];
const DELAY_BAD: RGB = [255, 59, 48];
const NO_RT: RGB = [225, 230, 240];

/** Line widths in metres (core), clamped in pixels. */
const CORE_W: Record<Mode, number> = { sbahn: 7, rail: 6, ubahn: 6, tram: 4, bus: 3, ferry: 4 };
const CORE_MIN: Record<Mode, number> = { sbahn: 2.4, rail: 1.7, ubahn: 2.2, tram: 1.7, bus: 1.1, ferry: 1.4 };

const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mix = (a: RGB, b: RGB, f: number): RGB => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f].map(Math.round) as RGB;
/** Lift very dark line colours (U8 navy, S2 dark green) so they read on a night map; mid/light colours are kept. */
function vivid(c: RGB, floor = 0.26): RGB {
  const l = (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
  return l >= floor ? c : mix(c, [255, 255, 255], (floor - l) / (1 - l));
}
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const angDiff = (a: number, b: number) => ((b - a + 540) % 360) - 180;

// ---------- procedural meshes (unit size: x = length, y = width, z = height; scaled per instance) ----------

function prism(rings: { z: number; sx: number; sy: number; shade: number }[], top: number | null, cx = 0.03, cy = 0.3) {
  const plan: [number, number][] = [
    [-0.5 + cx, -0.5], [0.5 - cx, -0.5], [0.5, -0.5 + cy], [0.5, 0.5 - cy],
    [0.5 - cx, 0.5], [-0.5 + cx, 0.5], [-0.5, 0.5 - cy], [-0.5, -0.5 + cy],
  ]; // counter-clockwise seen from above
  const pos: number[] = [];
  const col: number[] = [];
  const v = (p: [number, number], r: (typeof rings)[0], shade: number) => { pos.push(p[0] * r.sx, p[1] * r.sy, r.z); col.push(shade, shade, shade); };
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i], b = rings[i + 1];
    for (let j = 0; j < plan.length; j++) {
      const p = plan[j], q = plan[(j + 1) % plan.length];
      // two triangles, counter-clockwise from outside
      v(p, a, a.shade); v(q, a, a.shade); v(q, b, a.shade);
      v(p, a, a.shade); v(q, b, a.shade); v(p, b, a.shade);
    }
  }
  if (top !== null) {
    const r = rings[rings.length - 1];
    for (let j = 1; j + 1 < plan.length; j++) { v(plan[0], r, top); v(plan[j], r, top); v(plan[j + 1], r, top); }
  }
  // no normals: the layer then shades each face flat from screen-space derivatives, which stays correct under the
  // strongly non-uniform per-instance scale (a 110 m × 3 m train).
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}

// Shading is baked into vertex colours (unlit): it reads well on light and dark bases and needs no scene lights.
const BODY_MESH = prism([
  { z: 0, sx: 1, sy: 1, shade: 0.6 }, // skirt
  { z: 0.16, sx: 1, sy: 1, shade: 0.92 }, // body
  { z: 0.44, sx: 1, sy: 1, shade: 0.42 }, // window band
  { z: 0.78, sx: 1, sy: 1, shade: 0.88 }, // roof bevel
  { z: 1, sx: 0.985, sy: 0.72, shade: 0 },
], 1);
const PLATE_MESH = prism([{ z: 0, sx: 1, sy: 1, shade: 1 }, { z: 1, sx: 1, sy: 1, shade: 0 }], 1, 0.03, 0.5);

// ---------- state ----------

interface Route { name: string; mode: Mode; color: string; line: string; rgb: RGB }

interface Veh {
  key: string;
  r: number;
  mode: Mode;
  lon0: number; lat0: number; lon1: number; lat1: number; t0: number; t1: number;
  brg: number; // heading from the server (deg, clockwise from north)
  delay: number | null;
  offLon: number; offLat: number; offT: number; // blend from the previously displayed position
  angFrom: number; angT: number;
  born: number; died: number; // server-clock seconds; died = 0 while alive
  hist: number[]; // [t, lon, lat, ...] past positions for the trail
  x: number; y: number; ang: number; shown: boolean; // last displayed state
}

interface Trail { path: number[]; ts: number[]; color: RGBA; w: number }

function cleanStop(s: string): string {
  return s.replace(/\s*\((Berlin|Bln)\)/gi, '').replace(/\s*\[[^\]]*\]/g, '').replace(/\s{2,}/g, ' ').trim();
}
function shortStop(s: string): string {
  return cleanStop(s).replace(/^(S\+U|S|U)\s+/, '');
}
const timeFmt = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const hhmm = (s: number) => timeFmt.format(new Date(s * 1000));

function delayText(d: number | null, long = false): string {
  if (d === null) return long ? 'timetable only (no live data)' : 'timetable';
  if (Math.abs(d) < 60) return 'on time';
  const m = Math.round(Math.abs(d) / 60);
  return d > 0 ? `+${m} min${long ? ' late' : ''}` : `${m} min early`;
}
function delayRGB(d: number | null): RGB {
  if (d === null) return NO_RT;
  if (d >= 300) return DELAY_BAD;
  if (d >= 120) return DELAY_WARN;
  return DELAY_OK;
}

export function createTransitLayer(opts: { network?: boolean; ghost?: boolean } = {}): LayerController {
  let map: maplibregl.Map | null = null;
  let version: string | null = null;
  let routes: Route[] = [];
  let lines: TransitLine[] = [];
  let busLines: TransitLine[] = [];
  let busLinesState: 'none' | 'loading' | 'done' = 'none';
  let linePaths: { path: number[]; mode: Mode; line: string; rgb: RGB }[] = [];
  let busPaths: typeof linePaths = [];
  let railPaths: typeof linePaths = [];
  let surfacePaths: typeof linePaths = [];
  let ubahnPaths: typeof linePaths = [];

  const vehicles = new Map<string, Veh>();
  let list: Veh[] = [];
  let trails: Trail[] = [];
  let baseT = 0; // trail timestamps are relative to this (float32 precision on the GPU)
  let clockOffset = 0; // server seconds − client seconds
  const offsets: number[] = [];

  // typed attribute buffers, sized to `list`
  let pos = new Float32Array(0);
  let bodyMat = new Float32Array(0);
  let plateMat = new Float32Array(0);
  let bodyCol = new Uint8Array(0);
  let ghostCol = new Uint8Array(0);
  let plateCol = new Uint8Array(0);
  let glowCol = new Uint8Array(0);
  let glowRadius = new Float32Array(0); // px, focus views only
  let platePos = new Float32Array(0);
  let colorsDirty = true;

  let focus: FocusId = 'all';
  /** Modes shown in the current focus view; null = all (no focus). */
  let focusModes: Set<Mode> | null = null;
  const inFocus = (m: Mode) => !focusModes || focusModes.has(m);

  let selectedKey: string | null = null;
  let selectedLine: string | null = null;
  let detail: { key: string; at: number; d: TripDetail | null } | null = null;
  let detailLoading: string | null = null;

  let firstSymbolId: string | undefined;
  let status = 'loading';
  let stats = { n: 0, live: 0, onTime: 0, warn: 0, bad: 0, counts: {} as Record<string, number> };
  let rtMeta: { updated: number | null; stale: boolean; error?: string | null } = { updated: null, stale: true, error: null };
  let timer: ReturnType<typeof setInterval> | null = null;

  const serverNow = () => Date.now() / 1000 + clockOffset;

  // ---------- fetching ----------

  async function loadStatic(v: string) {
    const [r, l] = await Promise.all([
      transitApi.routes(),
      transitApi.lines(),
    ]);
    routes = r.routes.map((x) => ({ ...x, rgb: vivid(hex(x.color)) }));
    lines = l.lines;
    linePaths = lines.flatMap((ln) => ln.paths.map((path) => ({ path, mode: ln.mode, line: ln.line, rgb: vivid(hex(ln.color)) })));
    railPaths = linePaths.filter((d) => d.mode === 'sbahn' || d.mode === 'rail');
    surfacePaths = linePaths.filter((d) => d.mode !== 'ubahn');
    ubahnPaths = linePaths.filter((d) => d.mode === 'ubahn');
    version = v;
    colorsDirty = true;
    busLinesState = 'none';
    busPaths = [];
  }

  async function loadBusLines() {
    busLinesState = 'loading';
    try {
      const l = await transitApi.lines(['bus']);
      busLines = l.lines;
      busPaths = busLines.flatMap((ln) => ln.paths.map((path) => ({ path, mode: ln.mode, line: ln.line, rgb: vivid(hex(ln.color)) })));
      busLinesState = 'done';
    } catch {
      busLinesState = 'none';
    }
  }

  async function loadDetail(key: string) {
    if (detailLoading === key) return;
    detailLoading = key;
    try {
      const d = await transitApi.trip(key);
      if (selectedKey === key) detail = { key, at: Date.now(), d };
    } catch {
      if (selectedKey === key) detail = { key, at: Date.now(), d: null };
    } finally {
      detailLoading = null;
    }
  }

  let polling = false;
  async function poll() {
    if (polling) return; // the first poll also builds the line drawing, which can outlast the interval
    polling = true;
    try {
      const recv = Date.now() / 1000;
      const d = await transitApi.vehicles();
      rtMeta = { updated: d.realtime?.updated ?? null, stale: !!d.realtime?.stale, error: d.realtime?.error ?? null };
      if (d.version && d.version !== version) await loadStatic(d.version);
      if (d.t0) {
        // t0 is floored to the second, so the largest recent offset is the most accurate one; a clearly smaller one
        // means the worker corrected its clock (from the server's Date header), so start over.
        const off = d.t0 - recv;
        if (offsets.length && off < clockOffset - 2) offsets.length = 0;
        offsets.push(off);
        if (offsets.length > 6) offsets.shift();
        clockOffset = Math.max(...offsets);
        ingest(d.vehicles as VehicleRow[], d.t0, d.t1);
        stats.counts = d.counts ?? {};
      }
      // set after the snapshot is in, so the panel never says "no vehicles running" while they are being placed
      status = d.status;
      if (selectedKey && (!detail || detail.key !== selectedKey || Date.now() - detail.at > 15_000)) void loadDetail(selectedKey);
    } catch (e) {
      rtMeta = { ...rtMeta, stale: true, error: String(e) };
    } finally {
      polling = false;
    }
  }

  // ---------- snapshot ingestion ----------

  function ingest(rows: VehicleRow[], t0: number, t1: number) {
    const now = serverNow();
    if (!baseT) baseT = t0 - 60;
    const seen = new Set<string>();
    let live = 0, onTime = 0, warn = 0, bad = 0;
    for (const row of rows) {
      const [r, lon0, lat0, lon1, lat1, brg, delay, key] = row;
      seen.add(key);
      const route = routes[r];
      const mode = route?.mode ?? 'bus';
      let v = vehicles.get(key);
      if (delay !== null) {
        live++;
        if (Math.abs(delay) < 60) onTime++;
        if (delay >= 300) bad++; else if (delay >= 120) warn++;
      }
      if (!v || v.died) {
        v = {
          key, r, mode, lon0, lat0, lon1, lat1, t0, t1, brg, delay,
          offLon: 0, offLat: 0, offT: 0, angFrom: brg, angT: 0,
          born: vehicles.size === 0 && list.length === 0 ? now - FADE_S * Math.random() : now, died: 0,
          hist: [], x: lon0, y: lat0, ang: brg, shown: false,
        };
        vehicles.set(key, v);
      } else {
        // blend from where it is drawn now to the new estimate
        const f = Math.min(1.5, Math.max(0, (now - t0) / (t1 - t0)));
        const nx = lon0 + f * (lon1 - lon0), ny = lat0 + f * (lat1 - lat0);
        if (v.shown) {
          const dx = v.x - nx, dy = v.y - ny;
          // big jumps (detours, realtime corrections of minutes) are not worth sliding across the map
          const far = Math.abs(dx) > 0.004 || Math.abs(dy) > 0.0025;
          v.offLon = far ? 0 : dx; v.offLat = far ? 0 : dy; v.offT = now;
          v.angFrom = v.ang; v.angT = now;
        }
        Object.assign(v, { r, mode, lon0, lat0, lon1, lat1, t0, t1, brg, delay });
      }
      // trail history: one point per snapshot, kept for TRAIL_S + a margin
      const h = v.hist;
      if (!h.length || h[h.length - 3] < t0) h.push(t0, lon0, lat0);
      while (h.length > 3 && h[0] < t0 - TRAIL_S - 8) h.splice(0, 3);
    }
    for (const v of vehicles.values()) {
      if (!seen.has(v.key) && !v.died) v.died = now;
      if (v.died && now - v.died > FADE_S + 0.2) vehicles.delete(v.key);
    }
    list = [...vehicles.values()];
    stats = { ...stats, n: rows.length, live, onTime, warn, bad };

    buildTrails();

    const n = list.length;
    if (pos.length !== n * 3) {
      pos = new Float32Array(n * 3);
      platePos = new Float32Array(n * 3);
      bodyMat = new Float32Array(n * 12);
      plateMat = new Float32Array(n * 12);
      bodyCol = new Uint8Array(n * 4);
      ghostCol = new Uint8Array(n * 4);
      plateCol = new Uint8Array(n * 4);
      glowCol = new Uint8Array(n * 4);
      glowRadius = new Float32Array(n);
    }
    colorsDirty = true;
  }

  /** Trails: past points + the position at t1; the GPU clips the path at currentTime. */
  function buildTrails() {
    trails = [];
    for (const v of list) {
      if (v.died || !inFocus(v.mode)) continue;
      const h = v.hist;
      const path: number[] = [];
      const ts: number[] = [];
      for (let k = 0; k < h.length; k += 3) { path.push(h[k + 1], h[k + 2]); ts.push(h[k] - baseT); }
      path.push(v.lon1, v.lat1); ts.push(v.t1 - baseT);
      if (ts.length < 2) continue;
      const rgb = routes[v.r]?.rgb ?? [200, 200, 200];
      trails.push({ path, ts, color: [...rgb, focusModes ? 210 : v.mode === 'ubahn' ? 120 : 170], w: SPEC[v.mode].wid * (focusModes ? 1.6 : 1) });
    }
  }

  function fillColors() {
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const base = routes[v.r]?.rgb ?? [180, 180, 180];
      const under = v.mode === 'ubahn';
      // U-Bahn trains run underground: lighter, translucent bodies that glow in their line colour
      const body = under ? mix(base, [255, 255, 255], 0.2) : base;
      // in a focus view every shown train is drawn on top (opaque); the others are hidden
      const shown = inFocus(v.mode) ? 1 : 0;
      bodyCol.set([body[0], body[1], body[2], (under && !focusModes ? 200 : 255) * shown], i * 4);
      const lit = mix(base, [255, 255, 255], 0.5);
      glowCol.set([lit[0], lit[1], lit[2], 255 * shown], i * 4);
      const sel = v.key === selectedKey;
      // the selected vehicle stays clearly visible through buildings and from inside tunnels
      ghostCol.set([body[0], body[1], body[2], sel ? 230 : 70], i * 4);
      // U-Bahn: the plate glows in the line colour through the translucent body unless the train is late
      const late = v.delay !== null && v.delay >= 120;
      const halo = sel ? [255, 255, 255] as RGB : under && !late ? mix(base, [255, 255, 255], 0.5) : delayRGB(v.delay);
      const a = sel ? 240 : late ? 240 : under ? 170 : v.delay === null ? 110 : 150;
      plateCol.set([halo[0], halo[1], halo[2], a * shown], i * 4);
    }
    colorsDirty = false;
  }

  // ---------- per-frame update ----------

  function frame(nowMs: number) {
    const now = nowMs / 1000 + clockOffset;
    const zoom = map?.getZoom() ?? 13;
    const lat = map?.getCenter().lat ?? 52.52;
    const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom); // metres per CSS pixel
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 220);
    if (colorsDirty) fillColors();
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const f = Math.min(1.5, Math.max(0, (now - v.t0) / (v.t1 - v.t0)));
      const e = v.offT ? 1 - smooth((now - v.offT) / BLEND_S) : 0;
      const x = v.lon0 + f * (v.lon1 - v.lon0) + v.offLon * e;
      const y = v.lat0 + f * (v.lat1 - v.lat0) + v.offLat * e;
      const ang = v.angT ? v.angFrom + angDiff(v.angFrom, v.brg) * smooth((now - v.angT) / TURN_S) : v.brg;
      const appear = !inFocus(v.mode) ? 0 : v.died ? 1 - clamp01((now - v.died) / FADE_S) : smooth((now - v.born) / FADE_S);
      v.x = x; v.y = y; v.ang = ang; v.shown = true;

      const s = SPEC[v.mode];
      const sel = v.key === selectedKey;
      const boost = focusModes ? FOCUS_GROW : 1;
      const kx = Math.max(1, (s.minLen * boost * mpp) / s.len);
      const ky = Math.max(1, (s.minWid * boost * mpp) / s.wid);
      const kz = Math.min(ky, 2.5);
      const grow = sel ? 1.2 : 1;
      const L = s.len * kx * appear * grow, W = s.wid * ky * appear * grow, H = s.hgt * kz * appear * grow * (v.mode === 'ubahn' ? 0.8 : 1);
      const yaw = ((90 - ang) * Math.PI) / 180;
      const c = Math.cos(yaw), sn = Math.sin(yaw);
      const o = i * 12;
      bodyMat[o] = L * c; bodyMat[o + 1] = L * sn; bodyMat[o + 2] = 0;
      bodyMat[o + 3] = -W * sn; bodyMat[o + 4] = W * c; bodyMat[o + 5] = 0;
      bodyMat[o + 6] = 0; bodyMat[o + 7] = 0; bodyMat[o + 8] = H;
      bodyMat[o + 9] = 0; bodyMat[o + 10] = 0; bodyMat[o + 11] = 0;
      const pad = ((sel ? 5 + 4 * pulse : v.delay !== null && v.delay >= 120 ? 3.4 : 2.4) * mpp + 0.6) * appear;
      const PL = L + 2 * pad, PW = W + 2 * pad;
      plateMat[o] = PL * c; plateMat[o + 1] = PL * sn; plateMat[o + 2] = 0;
      plateMat[o + 3] = -PW * sn; plateMat[o + 4] = PW * c; plateMat[o + 5] = 0;
      plateMat[o + 6] = 0; plateMat[o + 7] = 0; plateMat[o + 8] = 0.25;
      plateMat[o + 9] = 0; plateMat[o + 10] = 0; plateMat[o + 11] = 0;
      // focus ring: around the whole vehicle (long trains too), 10–24 px
      if (focusModes) glowRadius[i] = Math.min(24, Math.max(10, (0.5 * Math.max(L, W)) / mpp + 4)) * appear;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = s.z;
      platePos[i * 3] = x; platePos[i * 3 + 1] = y; platePos[i * 3 + 2] = 0.05;
    }
    return { now, zoom, mpp };
  }

  // ---------- layers ----------

  const dash = new PathStyleExtension({ dash: true });
  // stable prop values: deck.gl compares props every frame, fresh arrays/objects would force attribute rebuilds
  const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;
  const XRAY = { depthCompare: 'always', depthWriteEnabled: false, cullMode: 'back' } as const;
  const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;
  const SLEEPER_DASH: [number, number] = [0.22, 0.5];
  const TUBE_DASH: [number, number] = [3, 2];
  type LP = (typeof linePaths)[0];
  /** PathLayer with the interleaved-mode `beforeId` and PathStyleExtension props typed in. */
  const pathLayer = (props: Partial<PathLayerProps<LP>> & { id: string; beforeId?: string; getDashArray?: [number, number]; dashJustified?: boolean }) =>
    new PathLayer<LP>(props as PathLayerProps<LP>);
  const lineAlpha = (line: string, base: number) => (selectedLine ? (line === selectedLine ? 255 : Math.round(base * 0.3)) : base);

  // focus view: only the focused network (bus lines from the separate bus drawing), bright and above the buildings
  let focusPaths: { src: LP[]; bus: LP[]; modes: Set<Mode> | null; out: LP[] } | null = null;
  function focusNetwork(): LP[] {
    const f = focusPaths;
    if (f && f.src === linePaths && f.bus === busPaths && f.modes === focusModes) return f.out;
    const out = focusModes?.has('bus') ? busPaths : linePaths.filter((d) => inFocus(d.mode));
    focusPaths = { src: linePaths, bus: busPaths, modes: focusModes, out };
    return out;
  }

  function focusNetworkLayers(): Layer[] {
    const data = focusNetwork();
    if (!data.length) return [];
    const sel = selectedLine;
    const bus = focusModes?.has('bus');
    // the bus network is dense: no glow, so the buses themselves stay the brightest thing
    return [
      !bus && pathLayer({
        id: 'transit-focus-glow', data, beforeId: firstSymbolId,
        getPath: (d) => d.path as any, positionFormat: 'XY',
        getColor: (d) => [...d.rgb, lineAlpha(d.line, 50)] as RGBA,
        getWidth: (d) => CORE_W[d.mode] * 5, widthUnits: 'meters', widthMinPixels: 7, widthMaxPixels: 28,
        capRounded: true, jointRounded: true,
        updateTriggers: { getColor: sel },
        parameters: ON_TOP,
      }),
      pathLayer({
        id: 'transit-focus-core', data, beforeId: firstSymbolId,
        getPath: (d) => d.path as any, positionFormat: 'XY',
        getColor: (d) => [...d.rgb, lineAlpha(d.line, bus ? 110 : 190)] as RGBA,
        getWidth: (d) => CORE_W[d.mode] * (d.line === sel ? 2 : 1.3), widthUnits: 'meters',
        widthMinPixels: bus ? 1.2 : 2.2, widthMaxPixels: 9, capRounded: true, jointRounded: true,
        updateTriggers: { getColor: sel, getWidth: sel },
        parameters: ON_TOP,
      }),
    ].filter((l): l is PathLayer<LP> => !!l);
  }

  function networkLayers(zoom: number): Layer[] {
    if (focusModes) return focusNetworkLayers();
    const sel = selectedLine;
    const beforeId = firstSymbolId;
    const out: Layer[] = [];
    if (busPaths.length && zoom >= BUS_LINES_ZOOM - 0.5) {
      const fade = clamp01((zoom - (BUS_LINES_ZOOM - 0.5)) / 1);
      out.push(pathLayer({
        id: 'transit-lines-bus', data: busPaths, beforeId,
        getPath: (d) => d.path as any, positionFormat: 'XY',
        getColor: (d) => [...d.rgb, d.line === sel ? 255 : Math.round(lineAlpha(d.line, 120) * fade)] as RGBA,
        getWidth: (d) => (d.line === sel ? 6 : 3), widthUnits: 'meters', widthMinPixels: 1, widthMaxPixels: 4,
        capRounded: true, jointRounded: true,
        updateTriggers: { getColor: [sel, Math.round(fade * 10)], getWidth: sel },
        parameters: NO_DEPTH_WRITE,
      }));
    }
    if (!linePaths.length) return out;
    const glowA = zoom < 12 ? 60 : 34;
    out.push(pathLayer({
      id: 'transit-lines-glow', data: linePaths, beforeId,
      getPath: (d) => d.path as any, positionFormat: 'XY',
      getColor: (d) => [...d.rgb, d.line === sel ? 110 : lineAlpha(d.line, d.mode === 'ubahn' ? glowA * 0.8 : glowA)] as RGBA,
      getWidth: (d) => CORE_W[d.mode] * (d.line === sel ? 7 : 4.5), widthUnits: 'meters', widthMinPixels: 5, widthMaxPixels: 26,
      capRounded: true, jointRounded: true,
      updateTriggers: { getColor: [sel, glowA], getWidth: sel },
      parameters: NO_DEPTH_WRITE,
    }));
    // rail feel: a dark "ladder" of sleepers under S-Bahn and regional lines when zoomed in
    if (zoom >= 14) {
      out.push(pathLayer({
        id: 'transit-lines-sleepers', data: railPaths, beforeId,
        getPath: (d) => d.path as any, positionFormat: 'XY',
        getColor: (d) => [...mix(d.rgb, [20, 22, 30], 0.45), lineAlpha(d.line, 200)] as RGBA,
        getWidth: (d) => CORE_W[d.mode] * 2.1, widthUnits: 'meters', widthMinPixels: 4, widthMaxPixels: 15,
        getDashArray: SLEEPER_DASH, dashJustified: false, extensions: [dash],
        opacity: clamp01(zoom - 14),
        updateTriggers: { getColor: sel },
        parameters: NO_DEPTH_WRITE,
      }));
    }
    out.push(pathLayer({
      id: 'transit-lines-core', data: surfacePaths, beforeId,
      getPath: (d) => d.path as any, positionFormat: 'XY',
      getColor: (d) => [...mix(d.rgb, [255, 255, 255], d.line === sel ? 0.25 : 0), lineAlpha(d.line, 175)] as RGBA,
      getWidth: (d) => CORE_W[d.mode] * (d.line === sel ? 1.6 : 1), widthUnits: 'meters',
      widthMinPixels: 1.5, widthMaxPixels: 8, capRounded: true, jointRounded: true,
      updateTriggers: { getColor: sel, getWidth: sel },
      parameters: NO_DEPTH_WRITE,
    }));
    // U-Bahn: a soft tube with a dashed bright core, reading as "underground"
    out.push(pathLayer({
      id: 'transit-lines-ubahn-tube', data: ubahnPaths, beforeId,
      getPath: (d) => d.path as any, positionFormat: 'XY',
      getColor: (d) => [...d.rgb, lineAlpha(d.line, 105)] as RGBA,
      getWidth: (d) => CORE_W.ubahn * (d.line === sel ? 2.6 : 1.9), widthUnits: 'meters', widthMinPixels: 3, widthMaxPixels: 13,
      capRounded: true, jointRounded: true,
      updateTriggers: { getColor: sel, getWidth: sel },
      parameters: NO_DEPTH_WRITE,
    }));
    out.push(pathLayer({
      id: 'transit-lines-ubahn-core', data: ubahnPaths, beforeId,
      getPath: (d) => d.path as any, positionFormat: 'XY',
      getColor: (d) => [...mix(d.rgb, [255, 255, 255], 0.45), lineAlpha(d.line, 240)] as RGBA,
      getWidth: (d) => CORE_W.ubahn * (d.line === sel ? 0.9 : 0.6), widthUnits: 'meters', widthMinPixels: 1.2, widthMaxPixels: 4.5,
      getDashArray: TUBE_DASH, dashJustified: true, extensions: [dash],
      updateTriggers: { getColor: sel, getWidth: sel },
      parameters: NO_DEPTH_WRITE,
    }));
    return out;
  }

  function vehicleLayers(now: number, zoom: number): Layer[] {
    const n = list.length;
    if (!n) return [];
    const out: Layer[] = [];
    const focused = !!focusModes;
    out.push(new TripsLayer<Trail>({
      id: 'transit-trails', data: trails,
      getPath: (d) => d.path as any, getTimestamps: (d) => d.ts, positionFormat: 'XY',
      getColor: (d) => d.color, getWidth: (d) => d.w, widthUnits: 'meters', widthMinPixels: 3, widthMaxPixels: 10,
      capRounded: true, jointRounded: true,
      fadeTrail: true, trailLength: TRAIL_S, currentTime: now - baseT,
      opacity: focused ? 0.9 : zoom < 11 ? 0.5 : 0.85,
      parameters: focused ? ON_TOP : NO_DEPTH_WRITE,
    }));
    // focus view: a soft, gently breathing glow in the line colour around every shown vehicle, findable at a glance
    if (focused) {
      const glow = { length: n, attributes: { getPosition: { value: pos, size: 3 }, getRadius: { value: glowRadius, size: 1 },
        getFillColor: { value: glowCol, size: 4, normalized: true }, getLineColor: { value: glowCol, size: 4, normalized: true } } } as any;
      const breathe = 1 + 0.12 * Math.sin(now * 2.4);
      out.push(new ScatterplotLayer({
        id: 'transit-focus-aura', data: glow, radiusUnits: 'pixels', radiusScale: 1.45 * breathe,
        opacity: 0.16, parameters: ON_TOP,
      }), new ScatterplotLayer({
        id: 'transit-focus-ring', data: glow, radiusUnits: 'pixels', radiusScale: breathe,
        filled: false, stroked: true,
        lineWidthUnits: 'pixels', getLineWidth: 1.6, opacity: 0.85, parameters: ON_TOP,
      }));
    }
    // halo plate on the ground: delay colour (green / amber / red), white pulse when selected
    out.push(new SimpleMeshLayer({
      id: 'transit-halo', mesh: PLATE_MESH as any,
      data: { length: n, attributes: {
        getPosition: { value: platePos, size: 3 },
        instanceModelMatrix: { value: plateMat, size: 12 },
        getColor: { value: plateCol, size: 4, normalized: true },
      } } as any,
      material: false, pickable: true,
      parameters: focused ? ON_TOP : NO_DEPTH_WRITE,
    }));
    // x-ray ghost: a faint copy drawn through buildings so vehicles never vanish completely at high pitch
    if (opts.ghost !== false && !focused) out.push(new SimpleMeshLayer({
      id: 'transit-ghost', mesh: BODY_MESH as any,
      data: { length: n, attributes: {
        getPosition: { value: pos, size: 3 },
        instanceModelMatrix: { value: bodyMat, size: 12 },
        getColor: { value: ghostCol, size: 4, normalized: true },
      } } as any,
      material: false,
      parameters: XRAY,
    }));
    out.push(new SimpleMeshLayer({
      id: 'transit-vehicles', mesh: BODY_MESH as any,
      data: { length: n, attributes: {
        getPosition: { value: pos, size: 3 },
        instanceModelMatrix: { value: bodyMat, size: 12 },
        getColor: { value: bodyCol, size: 4, normalized: true },
      } } as any,
      material: false,
      pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 90],
      ...(focused ? { parameters: XRAY } : {}),
    }));
    return out;
  }

  // ---------- selection ----------

  function routeOf(v: Veh | undefined) { return v ? routes[v.r] : undefined; }

  function title(r: Route | undefined, headsign: string | undefined): string {
    if (!r) return 'Vehicle';
    const name = /^\d/.test(r.name) ? `${MODE_LABEL[r.mode]} ${r.name}` : r.name;
    return headsign ? `${name} → ${shortStop(headsign)}` : name;
  }

  function makeSelection(key: string): Selection {
    const v0 = vehicles.get(key);
    const r0 = routeOf(v0);
    const det = () => (detail && detail.key === key ? detail.d : null);
    const sel: Selection = {
      kind: 'vehicle',
      key,
      get title() { return title(routeOf(vehicles.get(key)) ?? r0, det()?.headsign); },
      get subtitle() {
        const v = vehicles.get(key);
        const r = routeOf(v) ?? r0;
        const d = v ? v.delay : det()?.delay ?? null;
        return `${r ? MODE_LABEL[r.mode] : 'Vehicle'} · ${delayText(d, true)}${v?.died ? ' · arrived' : ''}`;
      },
      color: r0?.color ?? '#888888',
      get fields() {
        const v = vehicles.get(key);
        const r = routeOf(v) ?? r0;
        const d = det();
        const rows: [string, string][] = [];
        if (r) rows.push(['Line', `${r.name} · ${MODE_LABEL[r.mode]}`]);
        if (d) rows.push(['Direction', cleanStop(d.headsign)]);
        const delay = v ? v.delay : d?.delay ?? null;
        rows.push(['Delay', delayText(delay, true)]);
        if (d) {
          const now = serverNow();
          let next = d.next;
          while (next < d.stops.length - 1 && (d.stops[next].p ?? d.stops[next].t) < now - 20) next++;
          const stopRow = (k: number) => {
            const s = d.stops[k];
            const t = s.p ?? s.t;
            const mins = Math.round((t - now) / 60);
            const dd = s.p !== null ? Math.round((s.p - s.t) / 60) : 0;
            const eta = mins <= 0 ? 'now' : `in ${mins} min`;
            return `${cleanStop(s.name)} · ${hhmm(t)}${dd > 0 ? ` (+${dd})` : ''} · ${eta}`;
          };
          if (next > 0) {
            const p = d.stops[next - 1];
            rows.push(['Previous stop', `${cleanStop(p.name)} · ${hhmm(p.p ?? p.t)}`]);
          }
          rows.push(['Next stop', stopRow(next)]);
          for (let k = next + 1; k < Math.min(d.stops.length, next + 4); k++) rows.push(['Then', stopRow(k)]);
          const last = d.stops[d.stops.length - 1];
          if (next + 4 < d.stops.length) rows.push(['Terminus', `${cleanStop(last.name)} · ${hhmm(last.p ?? last.t)}`]);
          rows.push(['From', cleanStop(d.origin)]);
        } else {
          rows.push(['Next stop', 'loading…']);
        }
        rows.push(['Realtime', (d?.realtime ?? delay !== null) ? 'yes (VBB GTFS-RT)' : 'no, timetable estimate']);
        return rows;
      },
      position() {
        const v = vehicles.get(key);
        if (!v || (v.died && serverNow() - v.died > FADE_S)) return null;
        return [v.x, v.y];
      },
    };
    return sel;
  }

  /** Stats over the vehicles of the focused modes only (computed on demand: the HUD asks about once a second). */
  function focusStats(): typeof stats {
    let n = 0, live = 0, onTime = 0, warn = 0, bad = 0;
    for (const v of list) {
      if (v.died || !inFocus(v.mode)) continue;
      n++;
      if (v.delay === null) continue;
      live++;
      if (Math.abs(v.delay) < 60) onTime++;
      if (v.delay >= 300) bad++; else if (v.delay >= 120) warn++;
    }
    return { n, live, onTime, warn, bad, counts: stats.counts };
  }

  // ---------- controller ----------

  const controller: LayerController & { stats(): typeof stats } = {
    id: 'transit',
    label: 'Public transport',
    visible: true,

    start(m) {
      map = m;
      const findSymbol = () => { firstSymbolId = m.getStyle()?.layers?.find((l) => l.type === 'symbol')?.id; };
      findSymbol();
      m.on('styledata', findSymbol);
      void poll();
      timer = setInterval(poll, POLL_MS);
    },

    setVisible(v) { controller.visible = v; },

    setFocus(f) {
      focus = f;
      const modes = focusView(f).modes;
      focusModes = modes ? new Set(modes) : null;
      if (focusModes?.has('bus') && busLinesState === 'none' && version) void loadBusLines();
      buildTrails();
      colorsDirty = true;
    },

    deckLayers(nowMs) {
      if (!controller.visible) return [];
      const { now, zoom } = frame(nowMs);
      if ((zoom >= BUS_LINES_ZOOM - 0.5 || focusModes?.has('bus')) && busLinesState === 'none' && version) void loadBusLines();
      return [...(opts.network === false ? [] : networkLayers(zoom)), ...vehicleLayers(now, zoom)];
    },

    meta(): LayerMeta {
      const { n, live, onTime, warn, bad, counts } = focusModes ? focusStats() : stats;
      const noun = focusModes ? FOCUS_NOUN[focus] ?? 'vehicles' : 'vehicles';
      const pct = live ? Math.round((onTime / live) * 100) : null;
      const summary = !n
        ? status === 'building' ? 'building timetable index…' : status === 'ready' ? 'no vehicles running' : `timetable ${status}…`
        : `${n.toLocaleString('en')} ${noun} · ${pct === null ? 'no live data' : `${pct}% on time`}`;
      const legend: NonNullable<LayerMeta['legend']> = MODE_ORDER.filter((m) => counts[m] && inFocus(m)).map((m) => ({ color: MODE_SWATCH[m], label: MODE_LABEL[m], count: counts[m] }));
      if (live) {
        legend.push(
          { color: '#40D678', label: 'On time / < 2 min', count: live - warn - bad },
          { color: '#FFB300', label: '2–5 min late', count: warn },
          { color: '#FF3B30', label: '> 5 min late', count: bad },
        );
      }
      return {
        updated: rtMeta.updated,
        stale: rtMeta.stale,
        error: rtMeta.error,
        summary,
        stats: { [focusModes ? noun[0].toUpperCase() + noun.slice(1) : 'Vehicles']: n, Live: live, 'On time': pct === null ? '–' : `${pct}%` },
        legend,
      };
    },

    select(info: PickingInfo) {
      const id = info.layer?.id;
      if (id !== 'transit-vehicles' && id !== 'transit-halo') return null;
      const v = list[info.index];
      if (!v) return null;
      return makeSelection(v.key);
    },

    setSelected(key) {
      selectedKey = key;
      const v = key ? vehicles.get(key) : undefined;
      selectedLine = v ? routes[v.r]?.line ?? null : null;
      colorsDirty = true;
      if (key && (!detail || detail.key !== key)) { detail = null; void loadDetail(key); }
      if (!key) detail = null;
    },

    stats: () => stats,
  };
  return controller;
}

