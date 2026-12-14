// Aircraft around Berlin (adsb.lol, ODbL 1.0), served by server/src/feeds/adsb-aircraft.ts at /api/feeds/adsb-aircraft.
//
// The server polls adsb.lol every 180 s without an API key (15 s with one). The drawn plane never snaps: each frame
// it flies on with its own speed and is pulled toward where the last fix says it is now (fix + velocity × age, the
// age capped at 25 s with a fast feed, or one poll interval + 15 s with the keyless 3-min feed), with an exponential
// pull 1 − e^(−1.6·dt) — the motion model of Living Boston's web/src/live/fleet.ts (MIT, © 2026 Living Boston
// contributors). Once the extrapolation cap is reached the plane settles on its target; after FADE_* it fades out.
//
// Drawing: a small procedural 3D plane at its real height (GNSS altitude above ground, ft → m), heading-aligned and
// pitched by its climb rate; navigation lights (red port, green starboard, white strobe, red beacon); a fading
// contrail; the reported flight path as a faint dotted line; a thin altitude stalk and a shadow on the ground.
// Per-frame work is O(planes) (typically 10–100) on small arrays.
import type { Layer, PickingInfo } from '@deck.gl/core';
import { LineLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { TripsLayer } from '@deck.gl/geo-layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { themeFor } from '../../map/style.ts';
import { CHARSET } from './_glow.ts';

interface Aircraft {
  hex: string; flight: string | null; reg: string | null; type: string | null; cat: string | null;
  lon: number; lat: number; ground: boolean; altBaro: number | null; altGeom: number | null;
  gs: number | null; track: number | null; heading: number | null; vrate: number | null; squawk: string | null;
  t: number; seen: number; trail: [number, number, number, number][];
}
interface AircraftData { now: number; aircraft: Aircraft[]; keyed: boolean; intervalMs: number }
interface Api { updated: number | null; stale: boolean; error: string | null; data: AircraftData | null }

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

const URL_ = '/api/feeds/adsb-aircraft';
const CLIENT_POLL_MS = 15_000; // cheap: our own server's cache, not adsb.lol
const EXTRAP_S = 25; // extrapolate a fix at most this far ahead (fast, keyed feed)…
const MAX_EXTRAP_S = 195; // …or, when fixes are minutes apart, at most one poll interval + 15 s (and never more than this)
const PULL = 1.6; // per second: exponential pull of the drawn plane toward its extrapolated target
const SNAP_M = 6000; // farther than this from the target (or invisible): jump instead of easing
const FADE_FROM_S = 200; // start fading a plane whose last fix is older than this…
const FADE_TO_S = 280; // …gone at this age
const VRATE_MAX_S = 90; // apply the vertical rate for at most this long
const KT = 0.514444; // knots → m/s
const FT = 0.3048;
/** Ground level in Berlin on the WGS84 ellipsoid (≈ 40 m elevation + ≈ 40 m geoid). ADS-B GNSS altitude is ellipsoidal. */
const GROUND_ELLIPSOID_M = 80;
/** Ground elevation above sea level, for planes that report pressure altitude only. */
const GROUND_MSL_M = 45;
const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320;
const KY = 110_574;

// altitude bands (legend + tints)
const BANDS: { max: number; label: string; rgb: RGB }[] = [
  { max: 0, label: 'On the ground', rgb: [150, 160, 180] },
  { max: 1000, label: 'Below 1 km (approach)', rgb: [255, 176, 72] },
  { max: 5000, label: '1–5 km', rgb: [72, 210, 255] },
  { max: Infinity, label: 'Above 5 km', rgb: [182, 156, 255] },
];
const bandOf = (hM: number, ground: boolean) => (ground ? 0 : hM < 1000 ? 1 : hM < 5000 ? 2 : 3);
const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a: RGB, b: RGB, f: number): RGB => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };

/** Rough length (m) by ADS-B emitter category / ICAO type. */
function lengthOf(a: Aircraft): number {
  const t = a.type ?? '';
  if (/^(A38|B74|B77|A35|A34|B78|A33|IL96|AN12)/.test(t)) return 68;
  if (/^(H|EC|R44|R22|AS3|AS5|B06|B407|B429|EC\d|H\d)/.test(t) || a.cat === 'A7') return 13;
  switch (a.cat) {
    case 'A1': return 10;
    case 'A2': return 20;
    case 'A4': return 47;
    case 'A5': return 65;
    case 'B1': case 'B4': return 9;
    case 'B6': return 4;
    default: return 38;
  }
}

/** Height above the (flat) map in metres. */
function heightM(a: Aircraft): number {
  if (a.ground) return 0;
  if (a.altGeom !== null) return Math.max(20, a.altGeom * FT - GROUND_ELLIPSOID_M);
  if (a.altBaro !== null) return Math.max(20, a.altBaro * FT - GROUND_MSL_M);
  return 300;
}

// ---------- procedural plane mesh (unit length; x forward, y left, z up; vertex-colour shaded) ----------

function planeMesh() {
  const pos: number[] = [];
  const col: number[] = [];
  const tri = (a: number[], b: number[], c: number[], s: number) => { pos.push(...a, ...b, ...c); col.push(s, s, s, s, s, s, s, s, s); };
  const quad = (a: number[], b: number[], c: number[], d: number[], s: number) => { tri(a, b, c, s); tri(a, c, d, s); };
  // fuselage: octagonal tube from tail (x=-0.5) to nose (x=0.5), tapered at both ends
  const R = 0.055;
  const sections: [number, number, number][] = [[-0.5, 0.25, 0.35], [-0.38, 0.75, 0.15], [-0.2, 1, 0], [0.3, 1, 0], [0.43, 0.75, -0.05], [0.5, 0.18, -0.2]]; // x, radius factor, z shift (×R)
  const N = 8;
  for (let i = 0; i + 1 < sections.length; i++) {
    const [x0, r0, z0] = sections[i], [x1, r1, z1] = sections[i + 1];
    for (let k = 0; k < N; k++) {
      const a0 = (k / N) * Math.PI * 2, a1 = ((k + 1) / N) * Math.PI * 2;
      const p = (x: number, r: number, z: number, a: number) => [x, Math.cos(a) * r * R, (Math.sin(a) * r + z) * R + 0.07];
      const up = Math.sin((a0 + a1) / 2);
      const shade = 0.62 + 0.38 * Math.max(0, up) + (i === sections.length - 2 ? 0.05 : 0);
      quad(p(x0, r0, z0, a0), p(x0, r0, z0, a1), p(x1, r1, z1, a1), p(x1, r1, z1, a0), Math.min(1, shade));
    }
  }
  // cockpit windows: a dark band near the nose
  const wz = 0.07 + 0.045;
  quad([0.36, -0.03, wz], [0.36, 0.03, wz], [0.42, 0.025, wz - 0.012], [0.42, -0.025, wz - 0.012], 0.15);
  // wings: swept, slightly dihedral; both faces
  const wing = (side: number) => {
    const root = [[0.12, 0], [-0.1, 0]];
    const tip = [[-0.17, 0.47], [-0.27, 0.47]];
    const z0 = 0.05, z1 = 0.085;
    const A = [root[0][0], side * 0.04, z0], B = [tip[0][0], side * tip[0][1], z1], C = [tip[1][0], side * tip[1][1], z1], D = [root[1][0], side * 0.04, z0];
    quad(A, B, C, D, 0.95); quad(A, D, C, B, 0.5);
    // winglet
    quad(B, C, [C[0] - 0.01, C[1], C[2] + 0.05], [B[0] - 0.03, B[1], B[2] + 0.05], 0.8);
    // engine nacelle under the wing
    const ex = 0.02, ey = side * 0.17, ez = 0.025, er = 0.022;
    for (let k = 0; k < 6; k++) {
      const a0 = (k / 6) * Math.PI * 2, a1 = ((k + 1) / 6) * Math.PI * 2;
      const p = (x: number, a: number) => [x, ey + Math.cos(a) * er, ez + Math.sin(a) * er];
      quad(p(ex + 0.07, a0), p(ex + 0.07, a1), p(ex - 0.06, a1), p(ex - 0.06, a0), 0.55 + 0.3 * Math.max(0, Math.sin((a0 + a1) / 2)));
    }
  };
  wing(1); wing(-1);
  // horizontal stabiliser
  for (const side of [1, -1]) {
    const A = [-0.36, side * 0.02, 0.1], B = [-0.45, side * 0.17, 0.115], C = [-0.5, side * 0.17, 0.115], D = [-0.48, side * 0.02, 0.1];
    quad(A, B, C, D, 0.9); quad(A, D, C, B, 0.5);
  }
  // vertical fin (both faces)
  const F = [[-0.33, 0, 0.11], [-0.47, 0, 0.29], [-0.52, 0, 0.29], [-0.5, 0, 0.1]];
  quad(F[0], F[1], F[2], F[3], 0.82); quad(F[0], F[3], F[2], F[1], 0.72);
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}
const PLANE_MESH = planeMesh();
/** Wingtip / tail / top light positions in mesh units. */
const TIP_Y = 0.47, TIP_X = -0.22, TIP_Z = 0.085, TAIL_X = -0.5, TAIL_Z = 0.12, TOP_Z = 0.14;

// ---------- state ----------

interface Plane {
  a: Aircraft;
  hM: number; // height of the fix (m)
  len: number;
  band: number;
  born: number; // client ms
  init: boolean; // drawn state placed (first frame after the plane appeared)
  // drawn state
  x: number; y: number; z: number; yaw: number; pitch: number; alpha: number; scale: number;
  altFt: number | null; // extrapolated pressure altitude (or GNSS if no baro), for labels
}

interface Light { p: [number, number, number]; c: RGBA; r: number }
interface Contrail { path: number[][]; ts: number[]; color: RGBA; w: number }
interface Track { path: number[][]; color: RGBA; sel: boolean }

export default function createAircraftLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  const planes = new Map<string, Plane>();
  // debug hook (tests, video): window.__aircraft.planes()
  (globalThis as { __aircraft?: unknown }).__aircraft = {
    planes: () => [...planes.values()].filter((p) => p.alpha > 0.5).map((p) => ({ hex: p.a.hex, x: p.x, y: p.y, z: p.z, yaw: p.yaw, ground: p.a.ground })),
  };
  let list: Plane[] = [];
  let clockOffset = 0; // server ms − client ms (from the HTTP Date header)
  let api: Api | null = null;
  let selected: string | null = null;
  let tracks: Track[] = [];
  let tracksKey = '';
  let dark = true;
  let darkAt = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function poll() {
    try {
      const res = await fetch(URL_, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const date = Date.parse(res.headers.get('date') ?? '');
      if (Number.isFinite(date)) clockOffset = date + 500 - Date.now(); // Date has 1 s resolution
      api = (await res.json()) as Api;
      if (api.data) ingest(api.data);
    } catch (e) {
      api = { updated: api?.updated ?? null, stale: true, error: String(e), data: api?.data ?? null };
    }
  }

  function ingest(d: AircraftData) {
    const nowC = Date.now();
    const seen = new Set<string>();
    for (const a of d.aircraft) {
      seen.add(a.hex);
      const p = planes.get(a.hex);
      const hM = heightM(a);
      if (p) {
        if (p.a.t === a.t) { p.a = a; continue; } // same fix
        Object.assign(p, { a, hM, len: lengthOf(a), band: bandOf(hM, a.ground) }); // advance() eases toward it
      } else {
        planes.set(a.hex, { a, hM, len: lengthOf(a), band: bandOf(hM, a.ground), born: nowC, init: false, x: a.lon, y: a.lat, z: hM, yaw: 0, pitch: 0, alpha: 0, scale: 1, altFt: null });
      }
    }
    for (const [k, p] of planes) if (!seen.has(k) && (nowC + clockOffset - p.a.t) / 1000 > FADE_TO_S) planes.delete(k);
    list = [...planes.values()];
    tracksKey = '';
  }

  /** How far ahead (s) a fix may be extrapolated: 25 s with a fast feed, one poll interval + 15 s with a slow one. */
  const extrapCap = () => Math.min(MAX_EXTRAP_S, Math.max(EXTRAP_S, (api?.data?.intervalMs ?? 0) / 1000 + 15));

  /** Move the drawn plane by `dt` seconds toward where its last fix puts it at server time `t` (ms). */
  function advance(p: Plane, t: number, nowC: number, dt: number) {
    const a = p.a;
    const age = (t - a.t) / 1000;
    const cap = extrapCap();
    const ea = Math.max(0, Math.min(age, cap));
    const trk = a.track ?? a.heading ?? 0;
    const gs = (a.gs ?? 0) * KT;
    const moving = gs > 0.5;
    const r = (trk * Math.PI) / 180;
    const vx = moving ? (gs * Math.sin(r)) / KX : 0, vy = moving ? (gs * Math.cos(r)) / KY : 0; // degrees per second
    const tx = a.lon + vx * ea, ty = a.lat + vy * ea;
    const climbFt = ((a.vrate ?? 0) / 60) * Math.min(ea, VRATE_MAX_S);
    const tz = a.ground ? 0 : Math.max(20, p.hM + climbFt * FT);
    const alt0 = a.altBaro ?? a.altGeom;
    p.altFt = a.ground || alt0 === null ? null : Math.max(0, alt0 + climbFt);
    const yaw = a.ground && !moving ? a.heading ?? trk : trk;
    if (!p.init || p.alpha < 0.02 || Math.hypot((tx - p.x) * KX, (ty - p.y) * KY) > SNAP_M) {
      p.init = true; p.x = tx; p.y = ty; p.z = tz; p.yaw = yaw;
    } else {
      // fly on at the reported speed while the target still moves, and ease toward the target
      if (age < cap) { p.x += vx * dt; p.y += vy * dt; }
      const e = 1 - Math.exp(-dt * PULL);
      p.x += (tx - p.x) * e; p.y += (ty - p.y) * e;
      p.z += (tz - p.z) * (1 - Math.exp(-dt * 1.2));
      const dh = ((((yaw - p.yaw) % 360) + 540) % 360) - 180;
      p.yaw = (p.yaw + dh * (1 - Math.exp(-dt * 2)) + 360) % 360;
    }
    const climb = !a.ground && moving && a.vrate && age < cap ? Math.atan2((a.vrate * FT) / 60, gs) : 0;
    p.pitch = Math.max(-0.17, Math.min(0.2, climb));
    p.alpha = (1 - smooth((age - FADE_FROM_S) / (FADE_TO_S - FADE_FROM_S))) * smooth((nowC - p.born) / 800);
  }

  // stable props (deck compares props every frame)
  const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;
  const ADDITIVE = { depthWriteEnabled: false, blend: true, blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one' } as const;
  const dash = new PathStyleExtension({ dash: true });
  const DASH: [number, number] = [1, 2.2];

  let mats = new Float32Array(0);
  let cols = new Uint8Array(0);
  let posArr = new Float32Array(0);

  function buildTracks() {
    // the reported flight path: earlier fixes + the latest fix (drawn faint; the selected one brighter)
    const key = `${list.length}|${selected}|${list[0]?.a.t ?? 0}`;
    if (key === tracksKey) return;
    tracksKey = key;
    tracks = [];
    for (const p of list) {
      if (p.a.ground || p.a.trail.length < 1) continue;
      const path = p.a.trail.map(([lon, lat, alt]) => [lon, lat, alt < 0 ? 0 : Math.max(20, alt * FT - (p.a.altGeom !== null ? GROUND_ELLIPSOID_M : GROUND_MSL_M))]);
      path.push([p.a.lon, p.a.lat, p.hM]);
      const sel = p.a.hex === selected;
      tracks.push({ path, color: [...BANDS[p.band].rgb, sel ? 220 : 70] as RGBA, sel });
    }
  }

  let lastFrame = 0;
  function frameLayers(nowMs: number): Layer[] {
    const t = nowMs + clockOffset;
    // frame step for the easing; a long gap (tab hidden, layer off) is capped and the pull catches up
    const frameDt = lastFrame ? Math.max(0, Math.min(0.5, (nowMs - lastFrame) / 1000)) : 0;
    lastFrame = nowMs;
    const zoom = map?.getZoom() ?? 12;
    const lat = map?.getCenter().lat ?? 52.52;
    const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
    if (nowMs - darkAt > 5000) { dark = themeFor(new Date(nowMs)).isDark; darkAt = nowMs; }
    const n = list.length;
    if (mats.length !== n * 12) { mats = new Float32Array(n * 12); cols = new Uint8Array(n * 4); posArr = new Float32Array(n * 3); }
    const lights: Light[] = [];
    const halos: Plane[] = [];
    const contrails: Contrail[] = [];
    const stalks: { from: number[]; to: number[]; c: RGBA }[] = [];
    const shadows: { p: number[]; a: number }[] = [];
    const labels: { p: number[]; text: string; a: number; sel: boolean }[] = [];
    const body: RGB = dark ? [236, 240, 250] : [70, 80, 100];
    const strobeOn = (k: number) => { const ph = ((nowMs + k * 137) % 1300) / 1300; return ph < 0.05 || (ph > 0.12 && ph < 0.16); };
    const beaconOn = (k: number) => ((nowMs + k * 211) % 1100) / 1100 < 0.12;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      advance(p, t, nowMs, frameDt);
      const a = p.a;
      const sel = a.hex === selected;
      const minPx = a.ground ? 9 : sel ? 34 : 26;
      const S = Math.max(p.len, minPx * mpp) * p.alpha * (sel ? 1.15 : 1) * (a.ground ? 1 : 1);
      p.scale = S;
      const yaw = ((90 - p.yaw) * Math.PI) / 180;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(p.pitch), sp = Math.sin(p.pitch);
      const f = [cp * cy, cp * sy, sp], l = [-sy, cy, 0], u = [-sp * cy, -sp * sy, cp];
      const o = i * 12;
      mats[o] = S * f[0]; mats[o + 1] = S * f[1]; mats[o + 2] = S * f[2];
      mats[o + 3] = S * l[0]; mats[o + 4] = S * l[1]; mats[o + 5] = S * l[2];
      mats[o + 6] = S * u[0]; mats[o + 7] = S * u[1]; mats[o + 8] = S * u[2];
      mats[o + 9] = 0; mats[o + 10] = 0; mats[o + 11] = 0;
      posArr[i * 3] = p.x; posArr[i * 3 + 1] = p.y; posArr[i * 3 + 2] = p.z;
      const tint = mix(body, BANDS[p.band].rgb, sel ? 0.45 : 0.22);
      cols.set([tint[0], tint[1], tint[2], Math.round(255 * p.alpha)], i * 4);
      if (p.alpha < 0.02) continue;
      // light positions: offsets in metres → degrees
      const at = (fx: number, ly: number, uz: number): [number, number, number] => {
        const ex = S * (f[0] * fx + l[0] * ly + u[0] * uz), ey = S * (f[1] * fx + l[1] * ly + u[1] * uz), ez = S * (f[2] * fx + l[2] * ly + u[2] * uz);
        return [p.x + ex / KX, p.y + ey / KY, p.z + ez];
      };
      const A = p.alpha;
      const lr = a.ground ? 2.2 : 3.2;
      lights.push({ p: at(TIP_X, TIP_Y, TIP_Z), c: [255, 50, 60, 255 * A], r: lr }); // port (left): red
      lights.push({ p: at(TIP_X, -TIP_Y, TIP_Z), c: [60, 255, 120, 255 * A], r: lr }); // starboard: green
      if (strobeOn(i)) {
        lights.push({ p: at(TIP_X, TIP_Y, TIP_Z), c: [255, 255, 255, 255 * A], r: lr * 1.6 });
        lights.push({ p: at(TIP_X, -TIP_Y, TIP_Z), c: [255, 255, 255, 255 * A], r: lr * 1.6 });
        lights.push({ p: at(TAIL_X, 0, TAIL_Z), c: [255, 255, 255, 230 * A], r: lr * 1.3 });
      }
      if (beaconOn(i)) lights.push({ p: at(-0.05, 0, TOP_Z), c: [255, 40, 30, 255 * A], r: lr * 1.2 });
      halos.push(p);
      if (!a.ground) {
        // contrail: 25 s of travel behind the plane (at least ~60 px), fading to nothing
        const gs = (a.gs ?? 0) * KT;
        const len = Math.max(gs * 25, 60 * mpp);
        const back = at(-0.5, 0, 0.1);
        const tail = [back[0] - (f[0] * len) / KX, back[1] - (f[1] * len) / KY, Math.max(10, back[2] - f[2] * len)];
        const c = mix(dark ? [215, 230, 255] : [255, 255, 255], BANDS[p.band].rgb, 0.25);
        contrails.push({ path: [tail, back], ts: [0, 1], color: [c[0], c[1], c[2], (dark ? 190 : 230) * A], w: Math.max(6, p.len * 0.5) });
        stalks.push({ from: [p.x, p.y, 0], to: [p.x, p.y, p.z], c: [...BANDS[p.band].rgb, (sel ? 130 : 38) * A] as RGBA });
        shadows.push({ p: [p.x, p.y, 0.5], a: A });
        if (zoom >= 9.5 || sel) labels.push({ p: [p.x, p.y, p.z], text: `${a.flight ?? a.reg ?? a.hex.toUpperCase()}${p.altFt !== null ? `  ${fmt(Math.round(p.altFt / 100) * 100)} ft` : ''}`, a: A, sel });
      }
    }
    buildTracks();

    const out: Layer[] = [];
    out.push(new PathLayer<Track>({
      id: 'aircraft-tracks', data: tracks,
      getPath: (d: Track) => d.path as any, getColor: (d: Track) => d.color,
      getWidth: (d: Track) => (d.sel ? 2.2 : 1.4), widthUnits: 'pixels',
      getDashArray: DASH, dashJustified: true, extensions: [dash],
      parameters: NO_DEPTH_WRITE,
    } as any));
    out.push(new LineLayer<(typeof stalks)[0]>({
      id: 'aircraft-stalks', data: stalks,
      getSourcePosition: (d) => d.from as any, getTargetPosition: (d) => d.to as any,
      getColor: (d) => d.c, getWidth: 1, widthUnits: 'pixels',
      parameters: NO_DEPTH_WRITE,
    }));
    out.push(new ScatterplotLayer<(typeof shadows)[0]>({
      id: 'aircraft-shadows', data: shadows,
      getPosition: (d) => d.p as any, getRadius: 3, radiusUnits: 'pixels',
      getFillColor: (d) => (dark ? [180, 200, 255, 60 * d.a] : [20, 30, 50, 60 * d.a]) as RGBA,
      parameters: NO_DEPTH_WRITE,
    }));
    out.push(new TripsLayer<Contrail>({
      id: 'aircraft-contrails', data: contrails,
      getPath: (d) => d.path as any, getTimestamps: (d) => d.ts,
      getColor: (d) => d.color, getWidth: (d) => d.w, widthUnits: 'meters', widthMinPixels: 2.5, widthMaxPixels: 9,
      capRounded: true, fadeTrail: true, trailLength: 1, currentTime: 1,
      parameters: NO_DEPTH_WRITE,
    }));
    // soft glow around each plane: the pick target (small meshes are hard to hit) and a night-time halo
    out.push(new ScatterplotLayer<Plane>({
      id: 'aircraft-halo', data: halos,
      getPosition: (p) => [p.x, p.y, p.z], getRadius: (p) => (p.a.ground ? 7 : p.a.hex === selected ? 22 : 15), radiusUnits: 'pixels',
      getFillColor: (p) => [...BANDS[p.band].rgb, (p.a.hex === selected ? 90 : p.a.ground ? 24 : dark ? 52 : 34) * p.alpha] as RGBA,
      stroked: true, getLineColor: (p) => [255, 255, 255, p.a.hex === selected ? 230 * p.alpha : 0] as RGBA, lineWidthMinPixels: 1.5,
      pickable: true,
      parameters: NO_DEPTH_WRITE,
    }));
    out.push(new SimpleMeshLayer({
      id: 'aircraft-planes', mesh: PLANE_MESH as any,
      data: { length: n, attributes: {
        getPosition: { value: posArr, size: 3 },
        instanceModelMatrix: { value: mats, size: 12 },
        getColor: { value: cols, size: 4, normalized: true },
      } } as any,
      material: false, pickable: true,
    }));
    // navigation lights: a wide soft glow plus a bright core, additive
    out.push(new ScatterplotLayer<Light>({
      id: 'aircraft-lights-glow', data: lights,
      getPosition: (d) => d.p, getRadius: (d) => d.r * 2.6, radiusUnits: 'pixels',
      getFillColor: (d) => [d.c[0], d.c[1], d.c[2], d.c[3] * (dark ? 0.35 : 0.22)] as RGBA,
      parameters: ADDITIVE as any,
    }));
    out.push(new ScatterplotLayer<Light>({
      id: 'aircraft-lights', data: lights,
      getPosition: (d) => d.p, getRadius: (d) => d.r * 0.75, radiusUnits: 'pixels',
      getFillColor: (d) => d.c,
      parameters: NO_DEPTH_WRITE,
    }));
    // (no layer without labels: an empty 'auto' character set makes deck build a 1024×0 font atlas, which WebGL
    // rejects with "texSubImage2D: no canvas"; a fixed set also spares the per-frame glyph scan of new label arrays)
    if (labels.length) out.push(new TextLayer<(typeof labels)[0]>({
      id: 'aircraft-labels', data: labels,
      getPosition: (d) => d.p as any, getText: (d) => d.text,
      getColor: (d) => (dark ? [235, 242, 255, (d.sel ? 255 : 190) * d.a] : [30, 40, 60, (d.sel ? 255 : 210) * d.a]) as RGBA,
      getSize: (d) => (d.sel ? 13 : 11), sizeUnits: 'pixels',
      getPixelOffset: [0, -20], getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
      fontFamily: 'Mona Sans Variable, system-ui, sans-serif', fontWeight: 600, characterSet: CHARSET,
      outlineWidth: 2, outlineColor: dark ? [8, 12, 24, 200] : [255, 255, 255, 220], fontSettings: { sdf: true },
      parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
    }));
    return out;
  }

  function counts() {
    const c = [0, 0, 0, 0];
    const t = Date.now() + clockOffset;
    for (const p of list) if ((t - p.a.t) / 1000 < FADE_TO_S) c[p.band]++;
    return c;
  }

  const fmt = (n: number, d = 0) => n.toLocaleString('en', { maximumFractionDigits: d, minimumFractionDigits: d });
  const ago = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);
  const compass = (deg: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((deg % 360) + 360) % 360) / 45) % 8];

  function selection(key: string): Selection {
    const get = () => planes.get(key);
    const p0 = get()!;
    return {
      kind: 'vehicle',
      key,
      get title() { const a = (get() ?? p0).a; return a.flight ?? a.reg ?? a.hex.toUpperCase(); },
      get subtitle() {
        const a = (get() ?? p0).a;
        return [a.type ?? 'Aircraft', a.reg, a.ground ? 'on the ground' : `${fmt(Math.round((a.altBaro ?? a.altGeom ?? 0) / 100) * 100)} ft`].filter(Boolean).join(' · ');
      },
      color: hex(BANDS[p0.band].rgb),
      // a plane on the apron or taxiing barely moves: no Follow button (re-read each time the card opens)
      get followable() { return !(get() ?? p0).a.ground; },
      kindLabel: 'Aircraft',
      basis: 'observed', // ADS-B: the aircraft broadcasts its own GNSS position
      get asOf() { return (get() ?? p0).a.t - clockOffset; },
      get fields() {
        const p = get() ?? p0;
        const a = p.a;
        const t = Date.now() + clockOffset;
        const age = Math.max(0, (t - a.t) / 1000);
        const rows: [string, string][] = [];
        rows.push(['Callsign', a.flight ?? '–']);
        rows.push(['Type', a.type ?? '–']);
        if (a.reg) rows.push(['Registration', a.reg]);
        rows.push(['ICAO address', a.hex.toUpperCase()]);
        if (a.ground) rows.push(['Altitude', 'on the ground']);
        else {
          if (a.altBaro !== null) rows.push(['Altitude (baro)', `${fmt(a.altBaro)} ft · ${fmt(a.altBaro * FT)} m`]);
          if (a.altGeom !== null) rows.push(['Altitude (GNSS)', `${fmt(a.altGeom)} ft`]);
          if (a.vrate !== null) rows.push(['Vertical rate', Math.abs(a.vrate) < 64 ? 'level' : `${a.vrate > 0 ? 'climbing' : 'descending'} ${fmt(Math.abs(a.vrate))} ft/min`]);
        }
        if (a.gs !== null) rows.push(['Ground speed', `${fmt(a.gs)} kt · ${fmt(a.gs * 1.852)} km/h`]);
        const hd = a.track ?? a.heading;
        if (hd !== null) rows.push([a.track !== null ? 'Track' : 'Heading', `${fmt(hd)}° ${compass(hd)}`]);
        if (a.squawk) rows.push(['Squawk', a.squawk]);
        rows.push(['Data age', `${ago(age)} since the last fix from the receiver network`]);
        rows.push(['Position', age < 5 ? 'as received' : age > FADE_FROM_S ? 'too old, fading out' : age > extrapCap() ? `held at the last estimate (fix ${ago(age)} old)` : `extrapolated from the last fix (${ago(age)} ago)`]);
        rows.push(['Source', 'adsb.lol (ODbL 1.0)']);
        return rows;
      },
      position() {
        const p = get();
        return p && p.alpha > 0.02 ? [p.x, p.y] : null;
      },
      // framed from further out than a train, with its height so the camera keeps the aircraft (not the ground under
      // it) in view
      followTarget() {
        const p = get();
        return p ? { lengthM: p.len, heading: p.a.track ?? p.a.heading ?? p.yaw, altM: p.a.ground ? 0 : p.z, air: true } : null;
      },
    };
  }

  const ctrl: LayerController = {
    id: 'aircraft',
    label: 'Aircraft',
    visible: true,
    color: '#48D2FF',
    group: 'Move',
    start(m) {
      map = m;
      void poll();
      timer = setInterval(poll, CLIENT_POLL_MS);
    },
    setVisible(v) { ctrl.visible = v; },
    deckLayers(nowMs) {
      if (!ctrl.visible || !list.length) return [];
      return frameLayers(nowMs);
    },
    meta(): LayerMeta {
      const d = api?.data;
      const c = counts();
      const air = c[1] + c[2] + c[3];
      const every = d ? Math.round(d.intervalMs / 1000) : 180;
      return {
        updated: api?.updated ?? null,
        stale: api?.stale ?? true,
        error: api?.error ?? null,
        // honest about the method: adsb.lol is polled every `every` s; positions in between are dead-reckoned here
        summary: d ? `${air} airborne · ${c[0]} on ground · extrapolated` : api?.error ? 'Aircraft unavailable' : 'Loading aircraft…',
        stats: d ? { Airborne: air, 'On ground': c[0], 'Live fix': `every ${every >= 120 ? `${Math.round(every / 60)} min` : `${every} s`}, extrapolated between` } : undefined,
        legend: d ? BANDS.map((b, i) => ({ color: hex(b.rgb), label: b.label, count: c[i] })) : undefined,
      };
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      let p: Plane | undefined;
      if (id === 'aircraft-halo') p = planes.get((info.object as Plane)?.a?.hex);
      else if (id === 'aircraft-planes') p = list[info.index];
      else return null;
      return p ? selection(p.a.hex) : null;
    },
    setSelected(key) { selected = key && planes.has(key) ? key : null; tracksKey = ''; },
    /** The info card for a plane by its ICAO hex (ambient mode, search). */
    selectionFor(key) { return planes.has(key) ? selection(key) : null; },
  };
  void timer;
  return ctrl;
}
