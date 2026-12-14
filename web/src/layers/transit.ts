// Public transport layer: the network drawn as glowing lines in the official BVG / S-Bahn colours, and every
// running vehicle as a chain of 3D cars on the real track (articulated trams, buses and trains) with a short light
// trail and a delay halo.
//
// Data: GET /api/transit/vehicles every 5 s (each vehicle at t0 and t0 + 6 s, interpolated here every frame),
// /api/transit/routes and /api/transit/lines when the timetable version changes, /api/transit/lines?modes=bus once
// the map is zoomed in, and /api/transit/trip/:key for the selected vehicle.
//
// Performance: vehicle attributes live in typed arrays that are refilled in place every frame and handed to deck.gl
// as binary attributes (no per-frame object arrays, no accessor calls). Trails are a TripsLayer whose data changes
// only with a new snapshot; the per-frame head position comes from `currentTime` on the GPU.

import { COORDINATE_SYSTEM, type Layer, type PickingInfo } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer, TextLayer, type PathLayerProps } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { TripsLayer } from '@deck.gl/geo-layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type maplibregl from 'maplibre-gl';
import { transitApi } from '../transit/client.ts';
import { registerLabelObstacles, requestLabels, strongLabelBoxes, type LabelObstacle } from './feeds/_city.ts';
import { type Basis, type LayerController, type LayerMeta, type Selection } from '../core/types.ts';
import { focusView, type FocusId } from '../core/focus.ts';
import {
  MODE_LABEL, TRAM_COLOR, consistFor, isReplacement, kindLabel, consistLength, type Consist, BUS_COLOR, FERRY_COLOR, RAIL_COLOR,
  type Mode, type VehicleRow, type RoutesResponse, type LinesResponse, type TransitLine, type TripDetail,
} from '../../../shared/transit.ts';

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

// ---------- constants ----------

const POLL_MS = 5_000;
// Each snapshot's correction is spread evenly over slightly more than one poll interval (as Living Boston does):
// correcting within ~1 s and then cruising made every vehicle surge or brake every 5 s, which read as jitter.
const BLEND_S = (POLL_MS / 1000) * 1.1;
// Instance positions are float32: raw lon/lat would round latitude to ~0.4 m, so cars stepped and wobbled when zoomed
// in. They are stored as offsets from this origin instead (~1 cm precision across the city).
const ORIGIN: [number, number, number] = [13.4, 52.5, 0];
const LOCAL = { coordinateSystem: COORDINATE_SYSTEM.LNGLAT_OFFSETS, coordinateOrigin: ORIGIN } as const;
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
const toHSL = ([r, g, b]: RGB): RGB => {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
};
const fromHSL = ([h, s, l]: RGB): RGB => {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m].map((v) => Math.round(v * 255)) as RGB;
};
/**
 * Transit colour pipeline: the official line colour with its hue kept, made clearly brighter and more saturated so
 * the network and the vehicles glow on the night map and stay punchy on the light day map. Lightness is remapped
 * (0 → 0.22, 1 → 0.92), so dark colours are lifted most (S2 #005F27 → #00B349, U8 #224F86 → #1E6AC8, bus #95276E →
 * #D32194) while the order between lines is kept (S2 stays darker than S8); saturation is pushed up in proportion
 * to itself, so vivid colours get more vivid and muted ones (U5 brown) stay muted. `lift` adds lightness.
 */
function vivid(c: RGB, lift = 0): RGB {
  const [h, s, l] = toHSL(c);
  const s2 = s < 0.08 ? s : Math.min(1, s + (1 - s) * 0.6 * s); // muted browns stay brown
  const l2 = Math.min(0.94, 0.22 + 0.7 * l + lift);
  return fromHSL([h, s2, l2]);
}
const rgbHex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** Representative colour per mode for the legend (BVG/VBB product colours). */
const MODE_SWATCH = Object.fromEntries(Object.entries({
  ubahn: '#115D91', sbahn: '#008D4F', tram: TRAM_COLOR, bus: BUS_COLOR, ferry: FERRY_COLOR, rail: RAIL_COLOR,
}).map(([m, c]) => [m, rgbHex(vivid(hex(c)))])) as Record<Mode, string>; // as drawn on the map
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
/** Lofted car body: a cross-section (y, z) swept along x through stations that may shrink it (cab noses).
 *  Faces are coloured per (station segment, profile edge) so window bands, pillars and roofs read without lighting. */
function loft(st: { x: number; sy: number; sz: number }[], prof: [number, number][], shade: (k: number, j: number) => number, capBack: number, capFront: number) {
  const pos: number[] = [];
  const col: number[] = [];
  const P = (k: number, j: number): [number, number, number] => [st[k].x, prof[j][0] * st[k].sy, prof[j][1] * st[k].sz];
  const tri = (a: number[], b: number[], c: number[], g: number) => {
    // wind counter-clockwise seen from outside (outside = away from the body's centre line)
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (a[0] + b[0] + c[0]) / 3, cy = (a[1] + b[1] + c[1]) / 3, cz = (a[2] + b[2] + c[2]) / 3 - 0.5;
    const out = nx * cx * 0.15 + ny * cy + nz * cz >= 0;
    for (const q of out ? [a, b, c] : [a, c, b]) { pos.push(q[0], q[1], q[2]); col.push(g, g, g); }
  };
  const m = prof.length;
  for (let k = 0; k + 1 < st.length; k++) for (let j = 0; j < m; j++) {
    const g = shade(k, j), j2 = (j + 1) % m;
    const a = P(k, j), b = P(k, j2), c = P(k + 1, j2), d = P(k + 1, j);
    tri(a, b, c, g); tri(a, c, d, g);
  }
  for (const [k, g] of [[0, capBack], [st.length - 1, capFront]] as const) {
    const ctr = [st[k].x, 0, 0.5 * st[k].sz];
    for (let j = 0; j < m; j++) tri(ctr, P(k, j), P(k, (j + 1) % m), g);
  }
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}

// cross-section, counter-clockwise from the front: narrow skirt, straight sides, window band, rounded roof
const PROFILE: [number, number][] = [
  [-0.42, 0], [0.42, 0], [0.5, 0.13], [0.5, 0.46], [0.5, 0.8], [0.43, 0.94], [0.2, 1], [-0.2, 1], [-0.43, 0.94], [-0.5, 0.8], [-0.5, 0.46], [-0.5, 0.13],
];
// edge j of PROFILE → part: 0 underside, 1 skirt, 2 body, 3 window band, 4 shoulder, 5 roof
const PART = [0, 1, 2, 3, 4, 5, 5, 5, 4, 3, 2, 1];
const PART_SHADE = [0.25, 0.55, 0.95, 0.3, 0.78, 0.9];
const WINDOWS = 7;
const carStations = (nose: boolean) => {
  const st: { x: number; sy: number; sz: number }[] = [];
  const end = nose ? 0.43 : 0.5;
  for (let i = 0; i <= WINDOWS * 2; i++) st.push({ x: -0.5 + ((end + 0.5) * i) / (WINDOWS * 2), sy: 1, sz: 1 });
  if (nose) st.push({ x: 0.47, sy: 0.97, sz: 0.93 }, { x: 0.5, sy: 0.86, sz: 0.74 });
  return st;
};
const carShade = (nose: boolean) => (k: number, j: number) => {
  const part = PART[j];
  const nk = WINDOWS * 2;
  if (nose && k >= nk) return part === 3 || part === 4 ? 0.18 : part === 5 ? 0.8 : PART_SHADE[part]; // windscreen
  if (part === 3) return k === 0 || k === nk - 1 || k % 2 === 0 ? 0.82 : 0.3; // window pillars
  if (part === 2 && k % 4 === 1) return 0.82; // door seams
  return PART_SHADE[part];
};
/** Car with a driver's cab at +x (first car; mirrored for the last one). */
const CAB_MESH = loft(carStations(true), PROFILE, carShade(true), 0.45, 0.4);
/** Middle car / trailer section. */
const MID_MESH = loft(carStations(false), PROFILE, carShade(false), 0.3, 0.3);
// Low-detail cars: the same silhouette and colour bands without the window pillars and door seams (cab 96, middle
// car 48 triangles instead of ~410 / ~360). Used zoomed out (cars are a few pixels long; they are drawn at a minimum
// on-screen size) and always for the faint x-ray ghost. With ~1,300 cabs and ~1,500 middle cars city-wide, the full
// meshes plus their ghosts were ~2.1 M triangles a frame, the largest single cost on the map (perf pass, Dec 2026).
const carStationsLo = (nose: boolean) => (nose
  ? [{ x: -0.5, sy: 1, sz: 1 }, { x: 0.43, sy: 1, sz: 1 }, { x: 0.47, sy: 0.97, sz: 0.93 }, { x: 0.5, sy: 0.86, sz: 0.74 }]
  : [{ x: -0.5, sy: 1, sz: 1 }, { x: 0.5, sy: 1, sz: 1 }]);
const carShadeLo = (nose: boolean) => (k: number, j: number) => {
  const part = PART[j];
  if (nose && k >= 1) return part === 3 || part === 4 ? 0.18 : part === 5 ? 0.8 : PART_SHADE[part]; // windscreen
  return PART_SHADE[part];
};
const CAB_LO = loft(carStationsLo(true), PROFILE, carShadeLo(true), 0.45, 0.4);
const MID_LO = loft(carStationsLo(false), PROFILE, carShadeLo(false), 0.3, 0.3);
/** Full car meshes from this zoom. */
const CAR_DETAIL_Z = 15;

const PLATE_MESH = prism([{ z: 0, sx: 1, sy: 1, shade: 1 }, { z: 1, sx: 1, sy: 1, shade: 0 }], 1, 0.03, 0.5);

/** Point at distance d along a track [lon, lat, dist, ...] (linear extrapolation past either end). */
function trackAt(t: Float64Array, d: number): [number, number] {
  const n = t.length / 3;
  let k = 0;
  if (d >= t[(n - 1) * 3 + 2]) k = n - 2;
  else while (k < n - 2 && t[(k + 1) * 3 + 2] <= d) k++;
  // skip zero-length segments for the extrapolation direction
  let k2 = k + 1;
  while (k2 < n - 1 && t[k2 * 3 + 2] - t[k * 3 + 2] < 0.05) k2++;
  const d0 = t[k * 3 + 2], d1 = t[k2 * 3 + 2];
  const f = d1 > d0 ? (d - d0) / (d1 - d0) : 0;
  return [t[k * 3] + f * (t[k2 * 3] - t[k * 3]), t[k * 3 + 1] + f * (t[k2 * 3 + 1] - t[k * 3 + 1])];
}

// ---------- state ----------

interface Route { name: string; mode: Mode; color: string; line: string; rgb: RGB; body: RGB }

interface Veh {
  key: string;
  r: number;
  mode: Mode;
  lon0: number; lat0: number; lon1: number; lat1: number; t0: number; t1: number;
  brg: number; // heading from the server (deg, clockwise from north)
  delay: number | null;
  live: boolean; // position from a fresh live fix (BVG radar), not the timetable estimate
  offLon: number; offLat: number; offT: number; // blend from the previously displayed position
  angFrom: number; angT: number;
  born: number; died: number; // server-clock seconds; died = 0 while alive
  hist: number[]; // [t, lon, lat, ...] past positions for the trail
  cons: Consist;
  consKey?: string;
  len: number; // whole consist, metres
  trk: Float64Array | null; // track under the train: [lon, lat, dist, ...], dist from the tail end
  d0: number; d1: number; // head distance along trk at t0 / t1
  // per-frame scratch for the car pass
  pt?: (d: number) => [number, number];
  hx: number; hy: number; // displayed head position
  carF?: number; carPad?: number; carMp?: [number, number, number, number, number, number, number];
  x: number; y: number; ang: number; shown: boolean; // last displayed state
  inView?: boolean; // near the view this frame (cars are only built and drawn for these)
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

export function createTransitLayer(opts: { network?: boolean; ghost?: boolean } = {}): LayerController & { buried(info: PickingInfo): boolean } {
  let map: maplibregl.Map | null = null;
  let version: string | null = null;
  let routes: Route[] = [];
  let lines: TransitLine[] = [];
  let busLines: TransitLine[] = [];
  let busLinesState: 'none' | 'loading' | 'done' = 'none';
  let linePaths: { path: number[]; mode: Mode; line: string; rgb: RGB; name: string; base: RGB }[] = [];
  let busPaths: typeof linePaths = [];
  let railPaths: typeof linePaths = [];
  let surfacePaths: typeof linePaths = [];
  let ubahnPaths: typeof linePaths = [];

  const vehicles = new Map<string, Veh>();
  let list: Veh[] = [];
  let trails: Trail[] = [];
  let baseT = 0; // trail timestamps are relative to this (float32 precision on the GPU)
  let clockOffset = 0; // server seconds − client seconds, as used for drawing
  let clockTarget = 0; // best current estimate; clockOffset slews toward it so the clock never jumps
  let clockAt = 0; // client ms of the last slew step
  const offsets: number[] = [];

  // typed attribute buffers, sized to `list`
  let pos = new Float32Array(0);
  let bodyCol = new Uint8Array(0);
  let ghostCol = new Uint8Array(0);
  let plateCol = new Uint8Array(0);
  let glowCol = new Uint8Array(0);
  let glowRadius = new Float32Array(0); // px, focus views only
  // per car (cars of all vehicles; cabs first so the cab and middle-car layers can share one buffer)
  let nCars = 0, nCabs = 0;
  let carVeh = new Int32Array(0); // vehicle index in `list`
  let carNo = new Int16Array(0); // position in its consist (0 = front)
  let carFlip = new Uint8Array(0); // rear cab: mesh turned around
  let carPos = new Float32Array(0);
  let carMat = new Float32Array(0);
  let carPlatePos = new Float32Array(0);
  let carPlateMat = new Float32Array(0);
  let carBody = new Uint8Array(0);
  let carGhost = new Uint8Array(0);
  let carPlate = new Uint8Array(0);
  // the cars in view (view culling), compacted per frame in the same order (cabs first): what the layers draw.
  // drawCar[slot] = car index c. Cars off screen cost nothing on the GPU (city-wide there are ~2,800 cars, at z15
  // only a few hundred are in view).
  let nCabsDraw = 0, nCarsDraw = 0;
  let drawCar = new Int32Array(0);
  let dPos = new Float32Array(0), dMat = new Float32Array(0), dPlatePos = new Float32Array(0), dPlateMat = new Float32Array(0);
  let dBody = new Uint8Array(0), dGhost = new Uint8Array(0), dPlate = new Uint8Array(0);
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
  /** Live positions from the worker (BVG radar matched to GTFS trips): counts, match stats, cancelled trip keys. */
  let liveInfo: { updated: number | null; stale: boolean; error: string | null; t: number | null; positioned: number; cancelledHidden: number; cancelled: string[]; match: unknown } | null = null;
  let cancelledKeys = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const serverNow = () => Date.now() / 1000 + clockOffset;
  // debug hook (tests, console): window.__transit.vehicles()
  (globalThis as { __transit?: unknown }).__transit = {
    vehicles: () => list.filter((v) => !v.died).map((v) => ({ key: v.key, mode: v.mode, line: routes[v.r]?.name, x: v.x, y: v.y, ang: v.ang, cars: v.cons.lens.length, live: v.live })),
    /** Live-position counts: vehicles drawn, of them positioned from a live fix, estimated, cancelled hidden; match stats. */
    live: () => {
      const alive = list.filter((v) => !v.died);
      const positioned = alive.filter((v) => v.live).length;
      return { vehicles: alive.length, live: positioned, estimated: alive.length - positioned, cancelledHidden: liveInfo?.cancelledHidden ?? 0, info: liveInfo };
    },
  };

  // ---------- fetching ----------

  async function loadStatic(v: string) {
    const [r, l] = await Promise.all([
      transitApi.routes(),
      transitApi.lines(),
    ]);
    routes = r.routes.map((x) => ({ ...x, rgb: vivid(hex(x.color)), body: vivid(hex(x.color), 0.1) }));
    lines = l.lines;
    linePaths = lines.flatMap((ln) => ln.paths.map((path) => ({ path, mode: ln.mode, line: ln.line, rgb: vivid(hex(ln.color)), name: ln.name, base: hex(ln.color) })));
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
      busPaths = busLines.flatMap((ln) => ln.paths.map((path) => ({ path, mode: ln.mode, line: ln.line, rgb: vivid(hex(ln.color)), name: ln.name, base: hex(ln.color) })));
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
        clockTarget = Math.max(...offsets);
        // the first estimate and big corrections (clock fixes) are taken at once; sub-second refinements are slewed
        // in frame(): a step of even 0.5 s moved every bus ~5 m at once, which read as jitter
        if (!clockAt || Math.abs(clockTarget - clockOffset) > 2) clockOffset = clockTarget;
        liveInfo = d.live ?? null;
        cancelledKeys = new Set(d.live?.cancelled ?? []);
        ingest(d.vehicles as VehicleRow[], d.t0, d.t1, d.tracks, d.trackOff, d.livePos);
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

  function ingest(rows: VehicleRow[], t0: number, t1: number, tracks?: Float64Array, trackOff?: Int32Array, livePos?: Uint8Array) {
    const now = serverNow();
    if (!baseT) baseT = t0 - 60;
    const seen = new Set<string>();
    let live = 0, onTime = 0, warn = 0, bad = 0;
    for (let ri = 0; ri < rows.length; ri++) {
      const [r, lon0, lat0, lon1, lat1, brg, delay, key] = rows[ri];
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
          key, r, mode, lon0, lat0, lon1, lat1, t0, t1, brg, delay, live: false,
          offLon: 0, offLat: 0, offT: 0, angFrom: brg, angT: 0,
          born: vehicles.size === 0 && list.length === 0 ? now - FADE_S * Math.random() : now, died: 0,
          hist: [], x: lon0, y: lat0, hx: lon0, hy: lat0, ang: brg, shown: false,
          cons: consistFor(mode, route?.name ?? ''), len: 0, trk: null, d0: 0, d1: 0,
        };
        v.len = consistLength(v.cons);
        vehicles.set(key, v);
      } else {
        // blend from where it is drawn now to the new estimate
        // the new estimate where it will actually be drawn: on the track when there is one (the straight chord between
        // the two snapshot points cuts corners, which made every snapshot nudge vehicles on curves)
        const f = Math.min(1.5, Math.max(0, (now - t0) / (t1 - t0)));
        let nx = lon0 + f * (lon1 - lon0), ny = lat0 + f * (lat1 - lat0);
        if (tracks && trackOff) {
          const o = trackOff[ri], n = tracks[o + 2];
          if (n >= 2) [nx, ny] = trackAt(tracks.subarray(o + 3, o + 3 + n * 3), tracks[o] + f * (tracks[o + 1] - tracks[o]));
        }
        if (v.shown) {
          const dx = v.hx - nx, dy = v.hy - ny;
          // big jumps (detours, realtime corrections of minutes) are not worth sliding across the map
          const far = Math.abs(dx) > 0.004 || Math.abs(dy) > 0.0025;
          v.offLon = far ? 0 : dx; v.offLat = far ? 0 : dy; v.offT = now;
          v.angFrom = v.ang; v.angT = now;
        }
        Object.assign(v, { r, mode, lon0, lat0, lon1, lat1, t0, t1, brg, delay });
      }
      v.live = !!livePos?.[ri];
      // the formation follows the route: a vehicle first seen before the routes loaded (mode fell back to 'bus') or
      // whose route index changed with a new timetable version gets its proper cars
      const ck = `${mode}:${route?.name ?? ''}`;
      if (v.consKey !== ck) { v.consKey = ck; v.cons = consistFor(mode, route?.name ?? ''); v.len = consistLength(v.cons); }
      if (tracks && trackOff) {
        const o = trackOff[ri], n = tracks[o + 2];
        v.d0 = tracks[o]; v.d1 = tracks[o + 1];
        v.trk = tracks.subarray(o + 3, o + 3 + n * 3);
      } else v.trk = null;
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

    layoutCars();
    const n = list.length;
    if (pos.length !== n * 3) {
      pos = new Float32Array(n * 3);
      bodyCol = new Uint8Array(n * 4);
      ghostCol = new Uint8Array(n * 4);
      plateCol = new Uint8Array(n * 4);
      glowCol = new Uint8Array(n * 4);
      glowRadius = new Float32Array(n);
    }
    colorsDirty = true;
  }

  /** One instance per car: every vehicle's front cab, then rear cabs, then middle cars / trailers. */
  function layoutCars() {
    const cabs: number[] = [], mids: number[] = [];
    for (let i = 0; i < list.length; i++) {
      const v = list[i], k = v.cons.lens.length;
      const rearCab = k > 1 && v.mode !== 'bus';
      cabs.push(i, 0, 0);
      if (rearCab) cabs.push(i, k - 1, 1);
      for (let c = 1; c < (rearCab ? k - 1 : k); c++) mids.push(i, c, 0);
    }
    nCabs = cabs.length / 3;
    nCars = nCabs + mids.length / 3;
    if (carVeh.length < nCars) {
      const cap = Math.ceil(nCars * 1.2);
      carVeh = new Int32Array(cap); carNo = new Int16Array(cap); carFlip = new Uint8Array(cap);
      carPos = new Float32Array(cap * 3); carMat = new Float32Array(cap * 12);
      carPlatePos = new Float32Array(cap * 3); carPlateMat = new Float32Array(cap * 12);
      carBody = new Uint8Array(cap * 4); carGhost = new Uint8Array(cap * 4); carPlate = new Uint8Array(cap * 4);
    }
    const all = cabs.concat(mids);
    for (let c = 0; c < nCars; c++) { carVeh[c] = all[c * 3]; carNo[c] = all[c * 3 + 1]; carFlip[c] = all[c * 3 + 2]; }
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
      trails.push({ path, ts, color: [...rgb, focusModes ? 210 : v.mode === 'ubahn' ? 140 : 195], w: SPEC[v.mode].wid * (focusModes ? 1.6 : 1) });
    }
  }

  function fillColors() {
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const base = routes[v.r]?.rgb ?? [180, 180, 180];
      const under = v.mode === 'ubahn';
      // bodies a notch lighter than the lines (the mesh's baked shading darkens them); U-Bahn trains run
      // underground: lighter, translucent bodies that glow in their line colour
      const lifted = routes[v.r]?.body ?? base;
      const body = under ? mix(lifted, [255, 255, 255], 0.15) : lifted;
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
    for (let c = 0; c < nCars; c++) {
      const i = carVeh[c];
      carBody.set(bodyCol.subarray(i * 4, i * 4 + 4), c * 4);
      carGhost.set(ghostCol.subarray(i * 4, i * 4 + 4), c * 4);
      carPlate.set(plateCol.subarray(i * 4, i * 4 + 4), c * 4);
    }
    colorsDirty = false;
  }

  // ---------- per-frame update ----------

  function frame(nowMs: number) {
    const dtc = clockAt ? Math.min(0.25, Math.max(0, (nowMs - clockAt) / 1000)) : 0;
    clockAt = nowMs;
    const slew = 0.08 * dtc; // the drawing clock runs at most 8 % fast or slow while it catches up
    clockOffset += Math.max(-slew, Math.min(slew, clockTarget - clockOffset));
    const now = nowMs / 1000 + clockOffset;
    const zoom = map?.getZoom() ?? 13;
    const lat = map?.getCenter().lat ?? 52.52;
    const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom); // metres per CSS pixel
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 220);
    if (colorsDirty) fillColors();
    // view box with a generous margin (long trains, turning, the camera moving before the next frame): cars outside
    // it are neither built nor drawn (see cullCars)
    let vw = -Infinity, ve = Infinity, vs = -Infinity, vn = Infinity;
    if (map) {
      const b = map.getBounds();
      const mx = Math.max(0.01, (b.getEast() - b.getWest()) * 0.15), my = Math.max(0.006, (b.getNorth() - b.getSouth()) * 0.15);
      vw = b.getWest() - mx; ve = b.getEast() + mx; vs = b.getSouth() - my; vn = b.getNorth() + my;
    }
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const f = Math.min(1.5, Math.max(0, (now - v.t0) / (v.t1 - v.t0)));
      const e = v.offT ? 1 - clamp01((now - v.offT) / BLEND_S) : 0;
      const x = v.lon0 + f * (v.lon1 - v.lon0) + v.offLon * e;
      const y = v.lat0 + f * (v.lat1 - v.lat0) + v.offLat * e;
      const ang = v.angT ? v.angFrom + angDiff(v.angFrom, v.brg) * smooth((now - v.angT) / TURN_S) : v.brg;
      const appear = !inFocus(v.mode) ? 0 : v.died ? 1 - clamp01((now - v.died) / FADE_S) : smooth((now - v.born) / FADE_S);

      const s = SPEC[v.mode];
      const sel = v.key === selectedKey;
      const boost = focusModes ? FOCUS_GROW : 1;
      const kx = Math.max(1, (s.minLen * boost * mpp) / v.len);
      const ky = Math.max(1, (s.minWid * boost * mpp) / v.cons.wid);
      const kz = Math.min(ky, 2.5);
      const grow = sel ? 1.2 : 1;
      const W = v.cons.wid * ky * appear * grow, H = v.cons.hgt * kz * appear * grow * (v.mode === 'ubahn' ? 0.8 : 1);
      // the train as a chain of cars on the real track: each car's ends sit on the track (kinematic chain), so long
      // trains bend through curves. Zoomed out, the chain is stretched about its head so it stays readable.
      const head = v.d0 + Math.min(1.5, Math.max(0, f)) * (v.d1 - v.d0);
      const trk = v.trk && v.trk.length >= 6 ? v.trk : null;
      const hp = trk ? trackAt(trk, head) : [x, y];
      const hx = trk ? hp[0] + v.offLon * e : x, hy = trk ? hp[1] + v.offLat * e : y;
      const mLon = 111320 * Math.cos((hy * Math.PI) / 180), mLat = 110540;
      const ha = ((90 - ang) * Math.PI) / 180, hc = Math.cos(ha), hs = Math.sin(ha);
      const pt = trk
        ? (d: number): [number, number] => {
          const q = trackAt(trk, d);
          return [hx + (q[0] + v.offLon * e - hx) * kx, hy + (q[1] + v.offLat * e - hy) * kx];
        }
        : (d: number): [number, number] => [hx + ((d - head) * kx * hc) / mLon, hy + ((d - head) * kx * hs) / mLat];
      const mid = pt(head - v.len / 2);
      v.x = mid[0]; v.y = mid[1]; v.hx = hx; v.hy = hy; v.ang = ang; v.shown = true;
      v.carF = head; v.carMp = [mLon, mLat, kx, W, H, appear * grow, s.z];
      const pad = ((sel ? 5 + 4 * pulse : v.delay !== null && v.delay >= 120 ? 3.4 : 2.4) * mpp + 0.6) * appear;
      v.carPad = pad;
      // focus ring: around the whole vehicle (long trains too), 10–24 px
      if (focusModes) glowRadius[i] = Math.min(24, Math.max(10, (0.5 * v.len * kx) / mpp + 4)) * appear;
      pos[i * 3] = v.x - ORIGIN[0]; pos[i * 3 + 1] = v.y - ORIGIN[1]; pos[i * 3 + 2] = s.z;
      v.pt = pt;
      v.inView = (v.x >= vw && v.x <= ve && v.y >= vs && v.y <= vn) || sel;
    }
    // cars
    for (let c = 0; c < nCars; c++) {
      const v = list[carVeh[c]];
      if (!v.pt || !v.carMp || !v.inView) continue;
      const k = carNo[c];
      let front = v.carF!;
      for (let j = 0; j < k; j++) front -= v.cons.lens[j] + v.cons.gap;
      const len = v.cons.lens[k];
      const F = v.pt(front), R = v.pt(front - len);
      const [mLon, mLat, kx, W, H, sc, z] = v.carMp;
      let dx = (F[0] - R[0]) * mLon, dy = (F[1] - R[1]) * mLat;
      if (dx * dx + dy * dy < 1e-6) { const a = ((90 - v.ang) * Math.PI) / 180; dx = Math.cos(a); dy = Math.sin(a); }
      let yaw = Math.atan2(dy, dx);
      if (carFlip[c]) yaw += Math.PI;
      const L = len * kx * sc;
      const co = Math.cos(yaw), sn = Math.sin(yaw);
      const o = c * 12;
      carMat[o] = L * co; carMat[o + 1] = L * sn; carMat[o + 2] = 0;
      carMat[o + 3] = -W * sn; carMat[o + 4] = W * co; carMat[o + 5] = 0;
      carMat[o + 6] = 0; carMat[o + 7] = 0; carMat[o + 8] = H;
      carMat[o + 9] = 0; carMat[o + 10] = 0; carMat[o + 11] = 0;
      const PL = L + 2 * v.carPad!, PW = W + 2 * v.carPad!;
      carPlateMat[o] = PL * co; carPlateMat[o + 1] = PL * sn; carPlateMat[o + 2] = 0;
      carPlateMat[o + 3] = -PW * sn; carPlateMat[o + 4] = PW * co; carPlateMat[o + 5] = 0;
      carPlateMat[o + 6] = 0; carPlateMat[o + 7] = 0; carPlateMat[o + 8] = 0.25;
      carPlateMat[o + 9] = 0; carPlateMat[o + 10] = 0; carPlateMat[o + 11] = 0;
      const cx = (F[0] + R[0]) / 2, cy = (F[1] + R[1]) / 2;
      carPos[c * 3] = cx - ORIGIN[0]; carPos[c * 3 + 1] = cy - ORIGIN[1]; carPos[c * 3 + 2] = z;
      carPlatePos[c * 3] = cx - ORIGIN[0]; carPlatePos[c * 3 + 1] = cy - ORIGIN[1]; carPlatePos[c * 3 + 2] = 0.05;
    }
    cullCars();
    return { now, zoom, mpp };
  }

  /** Compact the cars whose vehicle is in (or near) the view into the d* buffers. */
  function cullCars() {
    if (drawCar.length < nCars) {
      const cap = carVeh.length;
      drawCar = new Int32Array(cap);
      dPos = new Float32Array(cap * 3); dMat = new Float32Array(cap * 12); dPlatePos = new Float32Array(cap * 3); dPlateMat = new Float32Array(cap * 12);
      dBody = new Uint8Array(cap * 4); dGhost = new Uint8Array(cap * 4); dPlate = new Uint8Array(cap * 4);
    }
    let k = 0;
    for (let c = 0; c < nCars; c++) {
      if (c === nCabs) nCabsDraw = k;
      const v = list[carVeh[c]];
      if (!v.inView) continue;
      drawCar[k] = c;
      // plain copies (subarray() would allocate 7 views per car per frame)
      for (let j = 0; j < 3; j++) { dPos[k * 3 + j] = carPos[c * 3 + j]; dPlatePos[k * 3 + j] = carPlatePos[c * 3 + j]; }
      for (let j = 0; j < 12; j++) { dMat[k * 12 + j] = carMat[c * 12 + j]; dPlateMat[k * 12 + j] = carPlateMat[c * 12 + j]; }
      for (let j = 0; j < 4; j++) { dBody[k * 4 + j] = carBody[c * 4 + j]; dGhost[k * 4 + j] = carGhost[c * 4 + j]; dPlate[k * 4 + j] = carPlate[c * 4 + j]; }
      k++;
    }
    if (nCabs >= nCars) nCabsDraw = k;
    nCarsDraw = k;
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

  // ---------- line badges: the line's name on a chip in its official colour, repeated along the line ----------

  interface Badge { pos: [number, number]; text: string; bg: RGBA; fg: RGBA; line: string; mode: Mode; prio: number }
  const BADGE_EVERY: Record<Mode, number> = { ubahn: 1600, sbahn: 2200, rail: 3500, tram: 1100, bus: 900, ferry: 1500 };
  const BADGE_PRIO: Record<Mode, number> = { ubahn: 90, sbahn: 80, rail: 50, tram: 60, bus: 30, ferry: 40 };
  function badgesFor(paths: LP[]): Badge[] {
    const out: Badge[] = [];
    for (const d of paths) {
      const p = d.path, n = p.length / 2;
      if (n < 2) continue;
      let total = 0;
      const seg: number[] = [0];
      for (let k = 1; k < n; k++) {
        const dx = (p[2 * k] - p[2 * k - 2]) * 67800, dy = (p[2 * k + 1] - p[2 * k - 1]) * 111320; // metres at Berlin's latitude
        total += Math.hypot(dx, dy); seg.push(total);
      }
      if (total < 350) continue;
      const every = BADGE_EVERY[d.mode];
      const count = Math.max(1, Math.round(total / every));
      const light = (0.2126 * d.base[0] + 0.7152 * d.base[1] + 0.0722 * d.base[2]) / 255 > 0.6;
      let k = 0;
      for (let i = 0; i < count; i++) {
        const at = ((i + 0.5) * total) / count;
        while (k < n - 2 && seg[k + 1] < at) k++;
        const f = seg[k + 1] > seg[k] ? (at - seg[k]) / (seg[k + 1] - seg[k]) : 0;
        out.push({
          pos: [p[2 * k] + f * (p[2 * k + 2] - p[2 * k]), p[2 * k + 1] + f * (p[2 * k + 3] - p[2 * k + 1])],
          text: isReplacement(d.mode, d.name) ? `SEV ${d.name}` : d.name, bg: [...d.base, 245], fg: light ? [18, 20, 28, 255] : [255, 255, 255, 255],
          line: d.line, mode: d.mode, prio: BADGE_PRIO[d.mode] + (i === 0 ? 5 : 0),
        });
      }
    }
    return out;
  }
  let badgeCache: { src: LP[]; bus: LP[]; rail: Badge[]; tram: Badge[]; bus2: Badge[] } | null = null;
  function badges() {
    if (!badgeCache || badgeCache.src !== linePaths || badgeCache.bus !== busPaths) {
      const all = badgesFor(linePaths);
      badgeCache = {
        src: linePaths, bus: busPaths,
        rail: all.filter((b) => b.mode === 'ubahn' || b.mode === 'sbahn' || b.mode === 'rail' || b.mode === 'ferry'),
        tram: all.filter((b) => b.mode === 'tram' || b.mode === 'bus'),
        bus2: badgesFor(busPaths),
      };
    }
    return badgeCache;
  }
  /** Screen-space declutter (deck's CollisionFilterExtension draws nothing in interleaved MapLibre mode): badges are
   *  placed greedily by priority, each one only if its chip doesn't overlap one already placed. Recomputed when the
   *  camera or the data changes. */
  let placed: { key: string; out: Map<string, Badge[]> } | null = null;
  function declutter(groups: [string, Badge[]][]): Map<string, Badge[]> {
    if (!map) return new Map(groups);
    const c = map.getCenter();
    const key = [c.lng.toFixed(5), c.lat.toFixed(5), map.getZoom().toFixed(3), map.getBearing().toFixed(1), map.getPitch().toFixed(1),
      ...groups.map(([id, d]) => `${id}${d.length}`), selectedLine, focus, strongLabelBoxes().v].join('|');
    if (placed && placed.key === key && groups.every(([id, d]) => placed!.out.get(`src:${id}`)?.[0] === d[0])) return placed.out;
    const W = map.getCanvas().clientWidth, H = map.getCanvas().clientHeight;
    const all: { b: Badge; g: string }[] = [];
    for (const [g, d] of groups) for (const b of d) all.push({ b, g });
    all.sort((x, y) => y.b.prio - x.b.prio);
    const CELL = 48;
    const grid = new Map<number, [number, number, number, number][]>();
    const out = new Map<string, Badge[]>(groups.map(([id, d]) => [id, [] as Badge[]]));
    groups.forEach(([id, d]) => out.set(`src:${id}`, d));
    // the most famous landmark names (layers/feeds/_city.ts, placed after the camera settles) keep their spot
    for (const rect of strongLabelBoxes().boxes) {
      for (let gx = Math.floor(rect[0] / CELL); gx <= Math.floor(rect[2] / CELL); gx++) for (let gy = Math.floor(rect[1] / CELL); gy <= Math.floor(rect[3] / CELL); gy++) {
        const k = gx * 4096 + gy; const cell = grid.get(k); if (cell) cell.push(rect); else grid.set(k, [rect]);
      }
    }
    const seenLine = new Map<string, [number, number][]>();
    for (const { b, g } of all) {
      const q = map.project(b.pos);
      if (q.x < -20 || q.y < -10 || q.x > W + 20 || q.y > H + 10) continue;
      const hw = (b.text.length * 7.6 + 12) / 2 + 3, hh = 11 + 3;
      // the same line no closer than ~140 px to itself
      const same = seenLine.get(b.line);
      if (same && same.some(([x, y]) => Math.abs(x - q.x) < 140 && Math.abs(y - q.y) < 140)) continue;
      const x0 = Math.floor((q.x - hw) / CELL), x1 = Math.floor((q.x + hw) / CELL), y0 = Math.floor((q.y - hh) / CELL), y1 = Math.floor((q.y + hh) / CELL);
      let hit = false;
      for (let gx = x0; gx <= x1 && !hit; gx++) for (let gy = y0; gy <= y1 && !hit; gy++) {
        for (const r of grid.get(gx * 4096 + gy) ?? []) if (q.x - hw < r[2] && q.x + hw > r[0] && q.y - hh < r[3] && q.y + hh > r[1]) { hit = true; break; }
      }
      if (hit) continue;
      const rect: [number, number, number, number] = [q.x - hw, q.y - hh, q.x + hw, q.y + hh];
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
        const k = gx * 4096 + gy; const cell = grid.get(k); if (cell) cell.push(rect); else grid.set(k, [rect]);
      }
      (same ?? seenLine.set(b.line, []).get(b.line)!).push([q.x, q.y]);
      out.get(g)!.push(b);
    }
    placed = { key, out };
    requestLabels(); // City labels (landmarks, markets…) keep clear of the badges: redo their pass once the camera settles
    return out;
  }
  /** Badges drawn in the last frame, as obstacles for the City labels' declutter pass (layers/feeds/_city.ts). */
  let drawnBadges: Badge[][] = [];
  function badgeObstacles(): LabelObstacle[] {
    if (!map || !controller.visible) return [];
    return drawnBadges.flat().map((b) => {
      const q = map!.project(b.pos);
      const hw = (b.text.length * 7.6 + 12) / 2 + 2;
      return { box: [q.x - hw, q.y - 11, q.x + hw, q.y + 11], weak: true };
    });
  }
  function badgeLayers(zoom: number): Layer[] {
    drawnBadges.length = 0;
    if (zoom < 11) return [];
    const b = badges();
    const sel = selectedLine;
    const keep = (x: Badge) => (sel ? x.line === sel : focusModes ? focusModes.has(x.mode) : true);
    const regional = (x: Badge) => x.mode !== 'rail' || zoom >= 12.8;
    const src = filterCache(sel, focusModes, zoom >= 12.8, zoom >= BUS_LINES_ZOOM - 0.5 || (!!focusModes?.has('bus') && zoom >= 13) || (!!sel && sel.startsWith('bus:')), zoom >= 12.8, () => [
      ['rail', b.rail.filter((x) => keep(x) && regional(x))],
      ['surface', zoom >= 12.8 ? b.tram.filter(keep) : []],
      ['bus', b.bus2.filter(keep)],
    ]);
    const shown = declutter(src.map(([id, d]) => [id, id === 'bus' && !src.busOn ? [] : d] as [string, Badge[]]));
    const Z0: Record<string, number> = { rail: 11, surface: 12.8, bus: 13 };
    const out: Layer[] = [];
    for (const [id] of src) {
      const data = shown.get(id) ?? [];
      const z0 = Z0[id];
      if (!data.length) continue;
      const a = Math.round(255 * clamp01((zoom - z0) / 0.6));
      if (a > 40) drawnBadges.push(data);
      out.push(new TextLayer<Badge>({
        id: `transit-badges-${id}`, data,
        getPosition: (d: Badge) => d.pos, getText: (d: Badge) => d.text,
        getColor: (d: Badge) => [d.fg[0], d.fg[1], d.fg[2], a],
        getBackgroundColor: (d: Badge) => [d.bg[0], d.bg[1], d.bg[2], Math.round(a * 0.96)],
        background: true, backgroundPadding: [5, 2, 5, 2], backgroundBorderRadius: id === 'rail' ? 4 : 9,
        getSize: id === 'rail' ? 12.5 : 11.5, sizeUnits: 'pixels',
        fontFamily: 'Inter, system-ui, -apple-system, sans-serif', fontWeight: 800, characterSet: 'auto',
        getTextAnchor: 'middle', getAlignmentBaseline: 'center',
        billboard: true,
        updateTriggers: { getColor: a, getBackgroundColor: a },
        parameters: ON_TOP_2D,
      } as any));
    }
    return out;
  }
  const ON_TOP_2D = { depthCompare: 'always', depthWriteEnabled: false } as const;
  // filtered badge lists, rebuilt only when what's filtered on changes (stable arrays keep deck from re-uploading)
  let fc: { k: string; v: [string, Badge[]][] & { busOn: boolean } } | null = null;
  function filterCache(sel: string | null, fm: Set<Mode> | null, tramOn: boolean, busOn: boolean, regOn: boolean, make: () => [string, Badge[]][]) {
    const k = [sel, fm ? [...fm].join() : '', tramOn, regOn, badgeCache?.src === linePaths, badgeCache?.bus.length, busPaths.length].join('|');
    if (!fc || fc.k !== k) fc = { k, v: Object.assign(make(), { busOn }) };
    fc.v.busOn = busOn;
    return fc.v;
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
        getColor: (d) => [...d.rgb, d.line === sel ? 255 : Math.round(lineAlpha(d.line, 150) * fade)] as RGBA,
        getWidth: (d) => (d.line === sel ? 6 : 3), widthUnits: 'meters', widthMinPixels: 1, widthMaxPixels: 4,
        capRounded: true, jointRounded: true,
        updateTriggers: { getColor: [sel, Math.round(fade * 10)], getWidth: sel },
        parameters: NO_DEPTH_WRITE,
      }));
    }
    if (!linePaths.length) return out;
    const glowA = zoom < 12 ? 72 : 46;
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
      getColor: (d) => [...mix(d.rgb, [255, 255, 255], d.line === sel ? 0.25 : 0), lineAlpha(d.line, 220)] as RGBA,
      getWidth: (d) => CORE_W[d.mode] * (d.line === sel ? 1.6 : 1), widthUnits: 'meters',
      widthMinPixels: 1.5, widthMaxPixels: 8, capRounded: true, jointRounded: true,
      updateTriggers: { getColor: sel, getWidth: sel },
      parameters: NO_DEPTH_WRITE,
    }));
    // U-Bahn: a soft tube with a dashed bright core, reading as "underground"
    out.push(pathLayer({
      id: 'transit-lines-ubahn-tube', data: ubahnPaths, beforeId,
      getPath: (d) => d.path as any, positionFormat: 'XY',
      getColor: (d) => [...d.rgb, lineAlpha(d.line, 130)] as RGBA,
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
        id: 'transit-focus-aura', data: glow, ...LOCAL, radiusUnits: 'pixels', radiusScale: 1.45 * breathe,
        opacity: 0.16, parameters: ON_TOP,
      }), new ScatterplotLayer({
        id: 'transit-focus-ring', data: glow, ...LOCAL, radiusUnits: 'pixels', radiusScale: breathe,
        filled: false, stroked: true,
        lineWidthUnits: 'pixels', getLineWidth: 1.6, opacity: 0.85, parameters: ON_TOP,
      }));
    }
    // halo plate under every car: delay colour (green / amber / red), white pulse when selected
    const cars = (from: number, to: number, mat: Float32Array, p: Float32Array, col: Uint8Array) => ({ length: to - from, attributes: {
      getPosition: { value: p.subarray(from * 3, to * 3), size: 3 },
      instanceModelMatrix: { value: mat.subarray(from * 12, to * 12), size: 12 },
      getColor: { value: col.subarray(from * 4, to * 4), size: 4, normalized: true },
    } }) as any;
    out.push(new SimpleMeshLayer({
      id: 'transit-halo', mesh: PLATE_MESH as any, ...LOCAL,
      data: cars(0, nCarsDraw, dPlateMat, dPlatePos, dPlate),
      material: false, pickable: true,
      parameters: focused ? ON_TOP : NO_DEPTH_WRITE,
    }));
    // cabs and middle cars are separate meshes over one shared buffer (cabs first)
    const lo = zoom < CAR_DETAIL_Z;
    const kinds = [['cab', lo ? CAB_LO : CAB_MESH, 0, nCabsDraw, CAB_LO], ['mid', lo ? MID_LO : MID_MESH, nCabsDraw, nCarsDraw, MID_LO]] as const;
    // x-ray ghost: a faint copy drawn through buildings so vehicles never vanish completely at high pitch
    if (opts.ghost !== false && !focused) for (const [k, , a, b, ghostMesh] of kinds) if (b > a) out.push(new SimpleMeshLayer({
      id: `transit-ghost-${k}`, mesh: ghostMesh as any, ...LOCAL, data: cars(a, b, dMat, dPos, dGhost),
      material: false, parameters: XRAY,
    }));
    for (const [k, mesh, a, b] of kinds) if (b > a) out.push(new SimpleMeshLayer({
      id: k === 'cab' ? 'transit-vehicles' : 'transit-vehicles-mid', mesh: mesh as any, ...LOCAL, data: cars(a, b, dMat, dPos, dBody),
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
    const name = isReplacement(r.mode, r.name) ? `Replacement bus ${r.name}` : /^\d/.test(r.name) ? `${MODE_LABEL[r.mode]} ${r.name}` : r.name;
    return headsign ? `${name} → ${shortStop(headsign)}` : name;
  }

  /** How the drawn position is known, for the card's chip and its Position row (they must agree). */
  function positionBasis(key: string): { basis: Basis; text: string } {
    const v = vehicles.get(key);
    const d = detail && detail.key === key ? detail.d : null;
    if (v?.live) return { basis: 'observed', text: 'live BVG position (HAFAS radar)' };
    if ((v ? v.delay : d?.delay ?? null) !== null || d?.realtime) return { basis: 'estimated', text: 'estimated: timetable + live delay (VBB GTFS-RT)' };
    return { basis: 'scheduled', text: 'timetable only (no live data for this trip)' };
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
        if (cancelledKeys.has(key)) return `${r ? kindLabel(r.mode, r.name) : 'Vehicle'} · cancelled`;
        return `${r ? kindLabel(r.mode, r.name) : 'Vehicle'} · ${delayText(d, true)}${v?.died ? ' · arrived' : ''}`;
      },
      color: r0?.color ?? '#888888',
      // provenance chip, the same basis as the card's Position row (positionBasis): a live BVG fix = observed,
      // timetable + live delay = estimated, timetable alone = scheduled
      get basis() { return positionBasis(key).basis; },
      get asOf() { return vehicles.get(key)?.live ? liveInfo?.updated ?? null : rtMeta.updated; },
      get fields() {
        const v = vehicles.get(key);
        const r = routeOf(v) ?? r0;
        const d = det();
        const rows: [string, string][] = [];
        if (r) rows.push(['Line', `${r.name} · ${kindLabel(r.mode, r.name)}`]);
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
        rows.push(['Realtime', (d?.realtime ?? delay !== null) ? 'yes (VBB GTFS-RT)' : 'no, timetable only']);
        if (cancelledKeys.has(key)) rows.push(['Status', 'cancelled (BVG)']);
        else rows.push(['Position', positionBasis(key).text]);
        return rows;
      },
      position() {
        const v = vehicles.get(key);
        if (!v || (v.died && serverNow() - v.died > FADE_S)) return null;
        return [v.x, v.y];
      },
      // the whole consist (v.x/v.y is its middle) and the heading it is drawn with
      followTarget() {
        const v = vehicles.get(key);
        return v ? { lengthM: v.len || SPEC[v.mode].len, heading: v.shown ? v.ang : v.brg } : null;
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

  /** The vehicle a pick hit, if any (vehicle meshes and halo plates use binary attributes: layer + index only). */
  function pickedVehicle(info: PickingInfo): Veh | undefined {
    const id = info.layer?.id;
    if (id !== 'transit-vehicles' && id !== 'transit-vehicles-mid' && id !== 'transit-halo') return undefined;
    const slot = info.index + (id === 'transit-vehicles-mid' ? nCabsDraw : 0);
    const c = slot >= 0 && slot < nCarsDraw ? drawCar[slot] : -1;
    return c >= 0 && c < nCars ? list[carVeh[c]] : undefined;
  }

  const controller: LayerController & { stats(): typeof stats; buried(info: PickingInfo): boolean } = {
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
      registerLabelObstacles('transit-badges', badgeObstacles);
    },

    setVisible(v) { controller.visible = v; requestLabels(); },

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
      return [...(opts.network === false ? [] : networkLayers(zoom)), ...vehicleLayers(now, zoom), ...(opts.network === false ? [] : badgeLayers(zoom))];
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
      const v = pickedVehicle(info);
      return v ? makeSelection(v.key) : null;
    },

    /** Is the picked vehicle one drawn underground (a U-Bahn train in its tunnel, seen as a translucent body or the
     *  x-ray ghost)? Deck's picking pass has no MapLibre buildings in it, so such a train would otherwise win a tap on
     *  whatever stands above it. In a focus view the trains are drawn on top of everything, and the selected one stays
     *  visible, so those count as visible. */
    buried(info: PickingInfo) {
      const v = pickedVehicle(info);
      return !!v && v.mode === 'ubahn' && !focusModes && v.key !== selectedKey;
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

  // ---------- search hooks (ui/search.ts) ----------
  // A line picked in the search panel is highlighted like a selected vehicle's line (the others dim); a vehicle
  // selection takes precedence while it lasts. selectionFor opens the normal vehicle card for a trip key.
  let searchLine: string | null = null;
  const setSelectedBase = controller.setSelected!;
  controller.setSelected = (key) => { setSelectedBase(key); selectedLine ??= searchLine; };
  controller.highlightLine = (line) => {
    searchLine = line;
    const v = selectedKey ? vehicles.get(selectedKey) : undefined;
    selectedLine = (v ? routes[v.r]?.line : null) ?? line;
  };
  controller.selectionFor = (key) => {
    const v = vehicles.get(key);
    return v && !v.died ? makeSelection(key) : null;
  };

  return controller;
}

