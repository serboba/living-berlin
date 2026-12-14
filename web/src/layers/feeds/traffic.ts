// Street traffic: REAL road conditions where open data exists, simulated cars on top.
//
// Real data (server/src/feeds/viz-traffic.ts, shared/traffic.ts):
//  - LIVE level of service per directed road section (VIZ Berlin "Verkehrslage", VMZ / HERE; ~18,400 sections,
//    polled by our server every 3 min). Drawn as a glow along the road: free flow faint green, heavy yellow-green,
//    slow amber, jam red, closed magenta. Tap a section for its live speed, free-flow speed and yearly volume.
//  - Yearly volumes "Verkehrsmengen DTVw 2023" (Geoportal Berlin): average weekday vehicles per road link, matched
//    to each section on the server. Used when the live feed is down as a static baseline glow.
//
// Cars are still a SIMULATION (no open floating-car or per-vehicle data exists, CLAUDE.md §4.8), but driven by the
// real data where a road matches: cars per km = hourly flow / speed (traffic-flow theory, k = q / v), with the flow
// from the road's DTVw × the Berlin time-of-day profile (_traffic-sim.ts) and the speed from the live section feed;
// cars drive at the live speed. Roads without a match fall back to the class-based simulation. The HUD says
// "Live" only while the live feed is fresh, and always calls the cars simulated.
//
// Cars drive on the real main roads (motorway, trunk, primary, secondary and a few tertiary) taken from the base
// map's OpenFreeMap / OpenMapTiles vector tiles. At night every car carries warm headlights and red taillights, so
// streets read as rivers of light; by day they are just small, muted cars, kept visually below public transport.
//
// Road extraction: map.querySourceFeatures on the base map's 'transportation' layer (debounced on move / tile load).
// Each tile's lines are clipped to the tile's own bounds (tiles carry a buffer, so neighbours overlap), tiles whose
// ancestor is also loaded are dropped (MapLibre shows parents while children load), and line ends are snapped into
// a small graph so cars can continue onto the next way. Each road piece is matched to the nearest live section per
// direction (PolyIndex, ≤ 20 m, similar heading). Cars are placed by weighted sampling: road length × cars per km
// per direction × a falloff around the view centre, capped at MAX_CARS.
//
// Performance: car state lives in plain objects (a few thousand), render attributes in typed arrays refilled in
// place every frame and handed to deck.gl as binary attributes (same pattern as transit.ts). Cars are not pickable;
// the section glow is.
import type { Layer, PickingInfo } from '@deck.gl/core';
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type maplibregl from 'maplibre-gl';
import { getJSON, type LayerController, type LayerMeta, type Selection } from '../../core/types.ts';
import { SRC } from '../../map/layers.ts';
import { themeFor } from '../../map/style.ts';
import { carsPerKm, densityAt, flowCarsPerKm, PROFILES, speedMs, type Density, type RoadClass } from './_traffic-sim.ts';
import { CATEGORY_LABEL, LOS_INFO, PolyIndex, decodePath, midOf, type Los, type TrafficLive, type TrafficNet } from '../../../../shared/traffic.ts';

const ID = 'traffic';
const MIN_ZOOM = 12.5;
const MAX_CARS = 2200;
const CLASSES: RoadClass[] = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];
const CLASS_IDX: Record<string, number> = Object.fromEntries(CLASSES.map((c, i) => [c, i]));
const LANE_W = 3.2; // m
const CAR_L = 4.5, CAR_W = 1.85, CAR_H = 1.45; // m
const M_LAT = 110_540;
const mLonAt = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

// ---------- car mesh (unit size: x = length, y = width, z = height; unlit, shading baked into vertex colours) ----------

type Rect = [number, number, number, number]; // x0, x1, y0, y1
/** A frustum from a bottom rectangle (z0) to a top rectangle (z1): four sides, front/back faces and a top. */
function frustum(pos: number[], col: number[], b: Rect, t: Rect, z0: number, z1: number, s: { side: number; front: number; back: number; top: number }) {
  const B = [[b[0], b[2]], [b[1], b[2]], [b[1], b[3]], [b[0], b[3]]];
  const T = [[t[0], t[2]], [t[1], t[2]], [t[1], t[3]], [t[0], t[3]]];
  // faces: 0 = right side (y0), 1 = front (x1), 2 = left side (y1), 3 = back (x0)
  const shade = [s.side, s.front, s.side, s.back];
  const v = (p: number[], z: number, g: number) => { pos.push(p[0], p[1], z); col.push(g, g, g); };
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4, g = shade[i];
    v(B[i], z0, g); v(B[j], z0, g); v(T[j], z1, g);
    v(B[i], z0, g); v(T[j], z1, g); v(T[i], z1, g);
  }
  v(T[0], z1, s.top); v(T[1], z1, s.top); v(T[2], z1, s.top);
  v(T[0], z1, s.top); v(T[2], z1, s.top); v(T[3], z1, s.top);
}

const CAR_MESH = (() => {
  const pos: number[] = [], col: number[] = [];
  // wheels / skirt (dark), body, glasshouse (dark glass sides, light roof)
  frustum(pos, col, [-0.42, 0.42, -0.46, 0.46], [-0.42, 0.42, -0.46, 0.46], 0, 0.2, { side: 0.16, front: 0.16, back: 0.16, top: 0.2 });
  frustum(pos, col, [-0.5, 0.5, -0.5, 0.5], [-0.48, 0.47, -0.48, 0.48], 0.2, 0.56, { side: 0.78, front: 0.66, back: 0.6, top: 0.96 });
  frustum(pos, col, [-0.36, 0.2, -0.45, 0.45], [-0.28, 0.06, -0.38, 0.38], 0.56, 1, { side: 0.3, front: 0.36, back: 0.34, top: 0.9 });
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
})();

// Muted car colours, weighted: mostly whites / greys / black, a few colours, some Berlin taxi ivory.
const PAINT: [number, number, number, number][] = [
  [236, 236, 232, 18], [196, 199, 203, 16], [140, 144, 150, 14], [92, 95, 101, 12], [44, 46, 50, 16],
  [58, 70, 96, 6], [118, 46, 46, 4], [72, 92, 78, 3], [150, 140, 120, 3], [90, 120, 160, 3], [232, 220, 186, 5],
];
const PAINT_SUM = PAINT.reduce((s, p) => s + p[3], 0);
function pickPaint(): number {
  let r = Math.random() * PAINT_SUM;
  for (let i = 0; i < PAINT.length; i++) if ((r -= PAINT[i][3]) <= 0) return i;
  return 0;
}

// ---------- road graph ----------

interface Edge {
  key: string; // stable across rebuilds when the same tile piece is still loaded
  xy: Float64Array; // lon, lat interleaved
  cum: Float64Array; // metres along the edge at each vertex
  len: number;
  cls: number; // index into CLASSES
  oneway: -1 | 0 | 1;
  a: number; b: number; // node ids at the start / end
  fall: number; // 0–1 weight around the view centre
  // real data (matched in matchEdges; -1 / 0 = no match)
  sf: number; sb: number; // live section index for driving forward (a → b) / backward
  dtv: number; // DTVw of the matched section (vehicles per weekday, both directions)
  wf: number; wb: number; // cars per km forward / backward (current)
  vf: number; vb: number; // speed m/s forward / backward (current)
}
interface Graph { edges: Edge[]; nodes: number[][]; /* node → incident edge ids */ cumW: Float64Array; totalW: number }
const EMPTY: Graph = { edges: [], nodes: [], cumW: new Float64Array(0), totalW: 0 };

/** Tile bounds (lon/lat) for a slippy tile. */
function tileBounds(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z;
  const lat = (yy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * yy) / n))) * 180) / Math.PI;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

/** Clip a polyline to a lon/lat rectangle (Liang–Barsky per segment); returns the inside pieces. */
function clipLine(line: number[][], bb: [number, number, number, number]): number[][][] {
  const out: number[][][] = [];
  let cur: number[][] | null = null;
  for (let i = 0; i + 1 < line.length; i++) {
    const [x0, y0] = line[i], [x1, y1] = line[i + 1];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1;
    const p = [-dx, dx, -dy, dy], q = [x0 - bb[0], bb[2] - x0, y0 - bb[1], bb[3] - y0];
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) {
      if (p[k] === 0) { if (q[k] < 0) ok = false; continue; }
      const r = q[k] / p[k];
      if (p[k] < 0) { if (r > t1) ok = false; else if (r > t0) t0 = r; } else { if (r < t0) ok = false; else if (r < t1) t1 = r; }
    }
    if (!ok || t1 - t0 < 1e-9) { if (cur) { out.push(cur); cur = null; } continue; }
    const A = [x0 + t0 * dx, y0 + t0 * dy], B = [x0 + t1 * dx, y0 + t1 * dy];
    if (!cur) cur = [A];
    cur.push(B);
    if (t1 < 1) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter((l) => l.length >= 2);
}

function buildGraph(map: maplibregl.Map, prev: Graph): Graph {
  let feats: maplibregl.GeoJSONFeature[];
  try {
    feats = map.querySourceFeatures(SRC, { sourceLayer: 'transportation', filter: ['in', ['get', 'class'], ['literal', CLASSES]] as any });
  } catch { return prev; }
  // tiles present; drop features of tiles whose ancestor is also loaded (parents shown while children load)
  type F = maplibregl.GeoJSONFeature & { _x: number; _y: number; _z: number };
  const tiles = new Set<string>();
  for (const f of feats as F[]) tiles.add(`${f._z}/${f._x}/${f._y}`);
  const covered = new Map<string, boolean>();
  const hasAncestor = (z: number, x: number, y: number) => {
    const k = `${z}/${x}/${y}`;
    let r = covered.get(k);
    if (r === undefined) {
      r = false;
      for (let zz = z - 1; zz >= 0 && !r; zz--) if (tiles.has(`${zz}/${x >> (z - zz)}/${y >> (z - zz)}`)) r = true;
      covered.set(k, r);
    }
    return r;
  };
  const center = map.getCenter();
  const zoom = map.getZoom();
  const cLon = center.lng, cLat = center.lat, kLon = mLonAt(cLat);
  // falloff radius: about a screen height around the centre
  const R = 78_271.5 * Math.cos((cLat * Math.PI) / 180) / 2 ** zoom * Math.max(700, map.getCanvas().clientHeight * 1.1);
  const tileInfo = new Map<string, [number, number, number, number] | null>();

  // node snapping: 1.5 m tolerance on a hashed grid
  const CELL = 2e-5, TOL2 = 1.5 * 1.5;
  const nodeXY: number[] = [];
  const grid = new Map<number, number[]>(); // key: gx * 2^22 + gy (both < 2^22 for lon/lat / 2e-5 in Europe)
  const nodeAt = (x: number, y: number) => {
    const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const ids = grid.get((gx + i) * 4194304 + gy + j);
      if (ids) for (let q = 0; q < ids.length; q++) {
        const id = ids[q];
        const dx = (nodeXY[id * 2] - x) * kLon, dy = (nodeXY[id * 2 + 1] - y) * M_LAT;
        if (dx * dx + dy * dy < TOL2) return id;
      }
    }
    const id = nodeXY.length / 2;
    nodeXY.push(x, y);
    const k = gx * 4194304 + gy;
    const cell = grid.get(k);
    if (cell) cell.push(id); else grid.set(k, [id]);
    return id;
  };

  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const f of feats as F[]) {
    const tk = `${f._z}/${f._x}/${f._y}`;
    let bb = tileInfo.get(tk);
    if (bb === undefined) {
      // skip tiles whose ancestor is loaded too, and tiles far from the view centre (the horizon at high pitch)
      const b = tileBounds(f._z, f._x, f._y);
      const nx = Math.min(Math.max(cLon, b[0]), b[2]), ny = Math.min(Math.max(cLat, b[1]), b[3]);
      const far = Math.hypot((nx - cLon) * kLon, (ny - cLat) * M_LAT) > 2.6 * R;
      bb = far || hasAncestor(f._z, f._x, f._y) ? null : b;
      tileInfo.set(tk, bb);
    }
    if (!bb) continue;
    const p = f.properties ?? {};
    if (p.brunnel === 'tunnel') continue; // tunnels: cars would drive on top of the city
    const cls = CLASS_IDX[p.class as string];
    if (cls === undefined) continue;
    const g = f.geometry;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    const ow = p.oneway === 1 || p.oneway === '1' ? 1 : p.oneway === -1 || p.oneway === '-1' ? -1 : 0;
    for (const raw of lines) for (const line of clipLine(raw, bb)) {
      const n = line.length;
      const xy = new Float64Array(n * 2), cum = new Float64Array(n);
      let L = 0;
      for (let i = 0; i < n; i++) {
        xy[i * 2] = line[i][0]; xy[i * 2 + 1] = line[i][1];
        if (i) L += Math.hypot((line[i][0] - line[i - 1][0]) * kLon, (line[i][1] - line[i - 1][1]) * M_LAT);
        cum[i] = L;
      }
      if (L < 3) continue;
      const a = nodeAt(xy[0], xy[1]), b = nodeAt(xy[(n - 1) * 2], xy[(n - 1) * 2 + 1]);
      const key = `${cls},${Math.round(xy[0] * 1e6)},${Math.round(xy[1] * 1e6)},${Math.round(xy[(n - 1) * 2] * 1e6)},${Math.round(xy[(n - 1) * 2 + 1] * 1e6)},${Math.round(L)}`;
      if (seen.has(key)) continue; // same piece twice (duplicate tiles)
      seen.add(key);
      const mx = xy[Math.floor(n / 2) * 2], my = xy[Math.floor(n / 2) * 2 + 1];
      const d = Math.hypot((mx - cLon) * kLon, (my - cLat) * M_LAT) / R;
      edges.push({ key, xy, cum, len: L, cls, oneway: ow, a, b, fall: 1 / (1 + d * d * d), sf: -1, sb: -1, dtv: 0, wf: 0, wb: 0, vf: 1, vb: 1 });
    }
  }
  const nodes: number[][] = Array.from({ length: nodeXY.length / 2 }, () => []);
  edges.forEach((e, i) => { nodes[e.a].push(i); if (e.b !== e.a) nodes[e.b].push(i); });
  return { edges, nodes, cumW: new Float64Array(edges.length), totalW: 0 };
}

// ---------- real data: network + live values ----------

interface Net {
  raw: TrafficNet;
  idx: PolyIndex; // directed section geometry
  draw: number[][][]; // section paths offset to the right of travel (both directions side by side)
  mid: [number, number][];
}
interface Envelope<T> { updated: number | null; stale: boolean; error?: string | null; data: T | null }

/** Live km/h for a section: null = no value (or no fresh live data), 0 = closed. */
function liveKmh(live: TrafficLive | null, seg: number): number | null {
  if (!live || seg < 0) return null;
  const c = live.los.charCodeAt(seg);
  if (c === 45 /* - */) return null;
  if (c === 55 /* 7 */) return 0;
  const v = live.v[seg];
  return v >= 0 ? v : null;
}

/** Match results by edge key (edges keep their key while their tile stays loaded); reset when the network changes. */
const matchCache = new WeakMap<Net, Map<string, [number, number]>>();

/** Match every road piece to the nearest live section per direction (≤ 20 m, heading within ~45°). */
function matchEdges(g: Graph, net: Net | null) {
  let cache = net ? matchCache.get(net) : undefined;
  if (net && !cache) { cache = new Map(); matchCache.set(net, cache); }
  for (const e of g.edges) {
    e.sf = e.sb = -1; e.dtv = 0;
    if (!net || !cache) continue;
    let hit = cache.get(e.key);
    if (!hit) {
      const m = midOf(e.xy);
      hit = [
        m && e.oneway !== -1 ? net.idx.nearest(m.lon, m.lat, m.dx, m.dy, 20, 0.7, true)?.i ?? -1 : -1,
        m && e.oneway !== 1 ? net.idx.nearest(m.lon, m.lat, -m.dx, -m.dy, 20, 0.7, true)?.i ?? -1 : -1,
      ];
      if (cache.size > 200_000) cache.clear();
      cache.set(e.key, hit);
    }
    [e.sf, e.sb] = hit;
    e.dtv = Math.max(e.sf >= 0 ? net.raw.segs.dtv[e.sf] : 0, e.sb >= 0 ? net.raw.segs.dtv[e.sb] : 0);
  }
}

/**
 * Per-direction cars/km and speed for every edge, and spawn weights (length × cars/km × falloff).
 * Matched roads: k = flow / speed from DTVw × time of day and the live speed; others: class-based simulation.
 * Returns the expected car count.
 */
function weigh(g: Graph, dens: number, live: TrafficLive | null): number {
  let w = 0;
  g.edges.forEach((e, i) => {
    const cls = CLASSES[e.cls];
    const lanes = PROFILES[cls].lanes;
    const simV = speedMs(cls, dens);
    for (const dir of [1, -1] as const) {
      let perKm = 0, v = simV;
      if (dir === 1 ? e.oneway !== -1 : e.oneway !== 1) {
        const kmh = liveKmh(live, dir === 1 ? e.sf : e.sb);
        if (kmh === 0) { perKm = 0; v = 1.2; } // closed: no new cars; any car already there crawls through
        else {
          if (kmh !== null) v = Math.max(kmh, 5) / 3.6;
          perKm = e.dtv > 0 ? flowCarsPerKm(e.dtv, dens, v * 3.6, lanes) : carsPerKm(cls, dens);
        }
      }
      if (dir === 1) { e.wf = perKm; e.vf = v; } else { e.wb = perKm; e.vb = v; }
    }
    w += (e.len / 1000) * (e.wf + e.wb) * e.fall;
    g.cumW[i] = w;
  });
  g.totalW = w;
  return w;
}

/** A flat lon/lat polyline shifted `m` metres to the right of its direction (vertex normals averaged). */
function offsetRight(p: Float64Array, m: number): number[][] {
  const n = p.length / 2, out: number[][] = [];
  const kx = mLonAt(p[1]);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    let dx = (p[b * 2] - p[a * 2]) * kx, dy = (p[b * 2 + 1] - p[a * 2 + 1]) * M_LAT;
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    out.push([p[i * 2] + (dy * m) / kx, p[i * 2 + 1] - (dx * m) / M_LAT]); // right of travel = (dy, -dx)
  }
  return out;
}

type RGB = [number, number, number];
/** Glow colour, alpha (night / day) and width (m) per level of service. */
const LOS_STYLE: Record<Los, { rgb: RGB; a: [number, number]; w: number }> = {
  3: { rgb: [40, 214, 120], a: [95, 120], w: 8 },
  2: { rgb: [196, 226, 52], a: [170, 185], w: 10 },
  1: { rgb: [255, 160, 28], a: [190, 210], w: 12 },
  0: { rgb: [255, 40, 46], a: [235, 240], w: 14 },
  7: { rgb: [214, 50, 140], a: [200, 220], w: 10 },
};
const FROZEN_MS = 30 * 60_000;
const BASE_RGB: RGB = [255, 214, 150]; // DTVw baseline (no live data)
const hexOf = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const COMPASS = ['northbound', 'north-east', 'eastbound', 'south-east', 'southbound', 'south-west', 'westbound', 'north-west'];
const berlinTime = (ms: number) => new Date(ms).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

// ---------- cars ----------

interface Car {
  e: number; // edge index
  s: number; // metres along the edge (edge coordinates, start → end)
  dir: 1 | -1;
  seg: number; // current vertex segment
  lane: number; // lateral offset in metres (to the right of travel)
  paint: number;
  next: number; // pre-picked next edge, -1 = dead end (fade out), -2 = not picked yet
  a: number; // appear 0–1
  out: boolean; // fading out (retired)
  yaw: number;
  vf: number; // speed factor (per-lane, so cars in one lane keep their spacing)
}

function laneOffset(e: Edge, laneIdx: number): number {
  const lanes = PROFILES[CLASSES[e.cls]].lanes;
  const k = laneIdx % lanes;
  return e.oneway ? (k - (lanes - 1) / 2) * LANE_W : LANE_W * (0.55 + k);
}

export default function createTrafficLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let graph: Graph = EMPTY;
  let builtAt: number | null = null;
  const cars: Car[] = [];
  let lastT = 0;
  let dens: Density = densityAt(Date.now());
  let densAt = 0;
  let target = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let buildMs = 0, matchMs = 0;
  // real data
  let net: Net | null = null;
  let netEnv: Envelope<unknown> | null = null;
  let netLoading = false, netTriedAt = 0;
  let liveEnv: Envelope<TrafficLive> | null = null;
  let liveRaw: TrafficLive | null = null; // last good values (aligned with `net` if live.net === net.builtAt)
  let glow: number[] = []; // section indices drawn, free flow first so jams end up on top
  let glowKey = '';
  let hotList: { src: number[]; at: number; ids: number[] } | null = null; // jammed sections, cached (stable data array)
  let selSeg = -1;
  let dark = false, darkAt = 0;
  /** Live values usable for colours and speeds: fresh and aligned with the loaded network. */
  /** Upstream frozen: the server still fetches, but no section changed for FROZEN_MS (the feed has no timestamp). */
  const frozen = () => !!liveRaw && liveRaw.at - liveRaw.changedAt > FROZEN_MS;
  const liveNow = (): TrafficLive | null =>
    net && liveRaw && liveEnv && !liveEnv.stale && liveRaw.net === net.raw.builtAt && !frozen() ? liveRaw : null;

  // render buffers (refilled in place every frame)
  let cap = 0;
  let pos = new Float32Array(0), mat = new Float32Array(0), col = new Uint8Array(0);
  let lpos = new Float32Array(0), lcol = new Uint8Array(0);
  let nShown = 0;
  function ensure(n: number) {
    if (n <= cap) return;
    cap = Math.max(n, Math.ceil(cap * 1.5), 256);
    pos = new Float32Array(cap * 3); mat = new Float32Array(cap * 12); col = new Uint8Array(cap * 4);
    lpos = new Float32Array(cap * 4 * 3); lcol = new Uint8Array(cap * 4 * 4);
  }

  function sampleEdge(): number {
    const g = graph;
    if (!g.totalW) return -1;
    const r = Math.random() * g.totalW;
    let lo = 0, hi = g.edges.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (g.cumW[m] < r) lo = m + 1; else hi = m; }
    return lo;
  }

  function place(c: Car, e: number, s: number, dir: 1 | -1) {
    const E = graph.edges[e];
    c.e = e; c.dir = dir; c.s = Math.min(Math.max(s, 0), E.len);
    let seg = 0;
    while (seg < E.cum.length - 2 && E.cum[seg + 1] < c.s) seg++;
    c.seg = seg;
    const lanes = PROFILES[CLASSES[E.cls]].lanes;
    const li = Math.floor(Math.random() * lanes);
    c.lane = laneOffset(E, li);
    c.vf = 0.92 + 0.08 * ((li + 1) / lanes); // inner lanes a bit faster; same lane, same speed
    c.next = -2;
  }

  function spawn(c?: Car): Car | null {
    const e = sampleEdge();
    if (e < 0) return null;
    const E = graph.edges[e];
    const dir: 1 | -1 = E.oneway === 1 ? 1 : E.oneway === -1 ? -1 : Math.random() * (E.wf + E.wb) < E.wf ? 1 : -1;
    const car = c ?? { e: 0, s: 0, dir: 1, seg: 0, lane: 0, paint: pickPaint(), next: -2, a: 0, out: false, yaw: 0, vf: 1 };
    car.a = 0; car.out = false; car.paint = c ? pickPaint() : car.paint;
    place(car, e, Math.random() * E.len, dir);
    car.yaw = NaN;
    return car;
  }

  /** Choose where a car goes at the end of its edge: prefer going straight on, bigger roads, never a U-turn. */
  function pickNext(c: Car): number {
    const E = graph.edges[c.e];
    const node = c.dir === 1 ? E.b : E.a;
    const inc = graph.nodes[node];
    if (!inc || inc.length < 2) return -1;
    // heading at the end of the current edge
    const n = E.cum.length;
    const [i0, i1] = c.dir === 1 ? [n - 2, n - 1] : [1, 0];
    const kx = mLonAt(E.xy[1]);
    let hx = (E.xy[i1 * 2] - E.xy[i0 * 2]) * kx, hy = (E.xy[i1 * 2 + 1] - E.xy[i0 * 2 + 1]) * M_LAT;
    const hl = Math.hypot(hx, hy) || 1; hx /= hl; hy /= hl;
    let best = -1, sum = 0;
    const cand: [number, number][] = [];
    for (const j of inc) {
      if (j === c.e) continue;
      const F = graph.edges[j];
      const fwd = F.a === node; // leaving F at its start → driving forward
      if ((fwd && F.oneway === -1) || (!fwd && F.oneway === 1)) continue;
      const m = F.cum.length;
      const [j0, j1] = fwd ? [0, 1] : [m - 1, m - 2];
      let fx = (F.xy[j1 * 2] - F.xy[j0 * 2]) * kx, fy = (F.xy[j1 * 2 + 1] - F.xy[j0 * 2 + 1]) * M_LAT;
      const fl = Math.hypot(fx, fy) || 1; fx /= fl; fy /= fl;
      const cos = hx * fx + hy * fy;
      if (cos < -0.5) continue; // no U-turns / hairpins
      const closed = (fwd ? F.vf : F.vb) < 2 && (fwd ? F.wf : F.wb) === 0; // live feed: section closed
      const w = PROFILES[CLASSES[F.cls]].perKm * (0.15 + Math.max(0, cos) ** 3 * 3) * (0.3 + 0.7 * F.fall) * (closed ? 0.03 : 1);
      cand.push([j, w]); sum += w;
    }
    if (!cand.length) return -1;
    let r = Math.random() * sum;
    for (const [j, w] of cand) { best = j; if ((r -= w) <= 0) break; }
    return best;
  }

  function enterNext(c: Car, overshoot: number): boolean {
    const j = c.next;
    if (j < 0) return false;
    const E = graph.edges[c.e];
    const node = c.dir === 1 ? E.b : E.a;
    const F = graph.edges[j];
    const fwd = F.a === node;
    const keepLane = c.lane;
    place(c, j, fwd ? overshoot : F.len - overshoot, fwd ? 1 : -1);
    // keep the lane if the new road has it (avoids sideways jumps), else the nearest one
    const lanes = PROFILES[CLASSES[F.cls]].lanes;
    let bestOff = c.lane, bd = Infinity;
    for (let k = 0; k < lanes; k++) { const o = laneOffset(F, k); const d = Math.abs(o - keepLane); if (d < bd) { bd = d; bestOff = o; } }
    c.lane = bestOff;
    // wander off into the far distance? retire and respawn near the view instead
    if (Math.random() > 0.35 + 0.65 * F.fall) c.out = true;
    return true;
  }

  // ---------- real data: load the network once (daily on the server), poll live values ----------
  async function loadNet() {
    if (netLoading || Date.now() - netTriedAt < 60_000) return;
    netLoading = true; netTriedAt = Date.now();
    try {
      const r = await getJSON<Envelope<TrafficNet>>('/api/feeds/viz-traffic-net');
      netEnv = { updated: r.updated, stale: r.stale, error: r.error ?? null, data: null };
      if (r.data && r.data.builtAt !== net?.raw.builtAt) {
        const t0 = performance.now();
        const paths = r.data.segs.path.map(decodePath);
        const draw = paths.map((p) => offsetRight(p, 3.5));
        const mid = paths.map((p) => { const m = midOf(p); return (m ? [m.lon, m.lat] : [p[0], p[1]]) as [number, number]; });
        net = { raw: r.data, idx: new PolyIndex(paths), draw, mid };
        glowKey = '';
        selSeg = -1;
        matchEdges(graph, net);
        if (graph.edges.length) target = Math.min(MAX_CARS, Math.round(weigh(graph, dens.value, liveNow())));
        console.log(`[traffic] network: ${paths.length} sections in ${Math.round(performance.now() - t0)} ms`);
      }
    } catch (e) {
      netEnv = { updated: netEnv?.updated ?? null, stale: true, error: String(e instanceof Error ? e.message : e), data: null };
    } finally { netLoading = false; }
  }
  async function pollLive() {
    if (!ctrl.visible) return;
    try {
      const r = await getJSON<Envelope<TrafficLive>>('/api/feeds/viz-traffic');
      liveEnv = { updated: r.updated, stale: r.stale, error: r.error ?? null, data: null };
      if (r.data) liveRaw = r.data;
    } catch (e) {
      liveEnv = { updated: liveEnv?.updated ?? null, stale: true, error: String(e instanceof Error ? e.message : e), data: null };
    }
    if (!net || (liveRaw && liveRaw.net !== net.raw.builtAt)) await loadNet(); // first load, or the server rebuilt it
    if (graph.edges.length) target = Math.min(MAX_CARS, Math.round(weigh(graph, dens.value, liveNow())));
  }

  /** Sections to draw, rebuilt when the live values change: with live data every section with a value (free flow
   *  first, jams last = on top); without it the DTVw baseline (sections with a yearly volume, quiet → busy). */
  function glowList(): number[] {
    const live = liveNow();
    const key = `${net?.raw.builtAt}|${live ? live.at : 'base'}`;
    if (key === glowKey || !net) return glow;
    glowKey = key;
    const n = net.raw.segs.gid.length;
    const ids: number[] = [];
    if (live) {
      const order = '3210'.split('');
      for (const ch of [...order, '7']) for (let i = 0; i < n; i++) if (live.los[i] === ch) ids.push(i);
    } else {
      const d = net.raw.segs.dtv;
      for (let i = 0; i < n; i++) if (d[i] > 0) ids.push(i);
      ids.sort((a, b) => d[a] - d[b]);
    }
    glow = ids;
    return glow;
  }

  // ---------- rebuild on view / tile changes ----------
  function rebuild() {
    timer = null;
    if (!map || !ctrl.visible || map.getZoom() < MIN_ZOOM - 0.3) return;
    const t0 = performance.now();
    const old = graph;
    const g = buildGraph(map, old);
    if (g === old) return;
    // keep cars on pieces that are still loaded (same key), respawn the others
    const byKey = new Map<string, number>();
    g.edges.forEach((e, i) => byKey.set(e.key, i));
    graph = g;
    const tm = performance.now();
    matchEdges(g, net);
    matchMs = performance.now() - tm;
    target = Math.min(MAX_CARS, Math.round(weigh(g, dens.value, liveNow())));
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      const j = old.edges[c.e] ? byKey.get(old.edges[c.e].key) : undefined;
      if (j === undefined) { if (!spawn(c)) cars.splice(i, 1); else c.a = -Math.random() * 0.8; continue; }
      c.e = j; c.next = -2;
    }
    builtAt = Date.now();
    buildMs = performance.now() - t0;
  }
  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(rebuild, ms);
  }

  // ---------- per frame ----------
  function step(now: number, zoom: number) {
    const dt = Math.min(0.25, Math.max(0, (now - lastT) / 1000));
    lastT = now;
    if (now - densAt > 5000 || now < densAt) {
      dens = densityAt(now); densAt = now;
      if (graph.edges.length) target = Math.min(MAX_CARS, Math.round(weigh(graph, dens.value, liveNow())));
    }
    if (!graph.edges.length) { target = 0; }
    // population: ramp towards the target (all at once on first fill)
    const alive = cars.reduce((k, c) => k + (c.out ? 0 : 1), 0);
    if (alive < target) {
      const add = cars.length === 0 ? target : Math.max(1, Math.ceil((target - alive) * 0.02));
      for (let i = 0; i < add; i++) { const c = spawn(); if (c) { c.a = alive ? 0 : -Math.random() * 0.6; cars.push(c); } }
    } else if (alive > target + 4) {
      let drop = Math.ceil((alive - target) * 0.02);
      for (let i = cars.length - 1; i >= 0 && drop > 0; i--) if (!cars[i].out) { cars[i].out = true; drop--; }
    }

    const mpp = (78_271.5 * Math.cos((52.52 * Math.PI) / 180)) / 2 ** zoom;
    const k = Math.max(1, (2.6 * mpp) / CAR_L); // grow when zoomed out so cars stay ≥ ~2.6 px long
    const kl = Math.min(k, 3);
    const day = themeFor(new Date(now)).daylight;
    const night = Math.min(1, Math.max(0, (0.65 - day) / 0.5)); // lights fade in through dusk
    const dim = 1 - 0.5 * night; // body colour darkens at night so the lights lead
    ensure(cars.length);
    let n = 0;
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (c.out) c.a -= dt * 2; else if (c.a < 1) c.a = Math.min(1, c.a + dt * 1.6);
      if (c.out && c.a <= 0) {
        // retired: respawn while we are below target, else remove
        if (cars.length > target || !spawn(c)) { cars[i] = cars[cars.length - 1]; cars.pop(); }
        continue;
      }
      let E = graph.edges[c.e];
      if (!E) { cars[i] = cars[cars.length - 1]; cars.pop(); continue; }
      const v = (c.dir === 1 ? E.vf : E.vb) * c.vf;
      c.s += c.dir * v * dt;
      if (c.next === -2) c.next = pickNext(c);
      // end of edge
      if (c.s > E.len || c.s < 0) {
        const over = c.s > E.len ? c.s - E.len : -c.s;
        if (!enterNext(c, over)) { c.s = Math.min(Math.max(c.s, 0), E.len); c.out = true; }
        E = graph.edges[c.e];
      } else if (c.next === -1 && !c.out && (c.dir === 1 ? E.len - c.s : c.s) < 6) {
        c.out = true; // dead end ahead (edge of the loaded data or road class ends): fade out
      }
      // locate segment
      const cum = E.cum, last = cum.length - 2;
      let sg = Math.min(c.seg, last);
      while (sg < last && cum[sg + 1] < c.s) sg++;
      while (sg > 0 && cum[sg] > c.s) sg--;
      c.seg = sg;
      const x0 = E.xy[sg * 2], y0 = E.xy[sg * 2 + 1], x1 = E.xy[sg * 2 + 2], y1 = E.xy[sg * 2 + 3];
      const sl = cum[sg + 1] - cum[sg] || 1;
      const f = (c.s - cum[sg]) / sl;
      const kx = mLonAt(y0);
      let tx = ((x1 - x0) * kx) / sl * c.dir, ty = ((y1 - y0) * M_LAT) / sl * c.dir;
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const off = c.lane * kl;
      const px = x0 + (x1 - x0) * f + (ty * off) / kx; // right of travel = (ty, -tx)
      const py = y0 + (y1 - y0) * f - (tx * off) / M_LAT;
      // smooth heading through polyline corners
      const yawT = Math.atan2(ty, tx);
      if (Number.isNaN(c.yaw)) c.yaw = yawT;
      else { let d = yawT - c.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); c.yaw += d * Math.min(1, dt * 10); }
      const sc = Math.max(0, c.a) * k;
      if (sc <= 0.01) continue;
      const co = Math.cos(c.yaw), sn = Math.sin(c.yaw);
      const L = CAR_L * sc, W = CAR_W * sc, H = CAR_H * Math.min(sc, 2.2);
      const o = n * 12;
      mat[o] = L * co; mat[o + 1] = L * sn; mat[o + 2] = 0;
      mat[o + 3] = -W * sn; mat[o + 4] = W * co; mat[o + 5] = 0;
      mat[o + 6] = 0; mat[o + 7] = 0; mat[o + 8] = H;
      mat[o + 9] = 0; mat[o + 10] = 0; mat[o + 11] = 0;
      pos[n * 3] = px; pos[n * 3 + 1] = py; pos[n * 3 + 2] = 0.05;
      const p = PAINT[c.paint];
      col[n * 4] = p[0] * dim; col[n * 4 + 1] = p[1] * dim; col[n * 4 + 2] = p[2] * dim; col[n * 4 + 3] = 255;
      if (night > 0) {
        // two headlights at the front, two taillights at the rear
        const hx = (L * 0.5 * co) / kx, hy = (L * 0.5 * sn) / M_LAT; // half length along heading, in degrees
        const wx = (-W * 0.36 * sn) / kx, wy = (W * 0.36 * co) / M_LAT; // lateral, in degrees
        const zl = 0.6 * Math.min(sc, 2.2);
        const la = Math.round(255 * night * Math.max(0, c.a));
        for (let q = 0; q < 4; q++) {
          const front = q < 2, side = q % 2 ? 1 : -1;
          const b = (n * 4 + q) * 3;
          lpos[b] = px + (front ? hx : -hx) + side * wx;
          lpos[b + 1] = py + (front ? hy : -hy) + side * wy;
          lpos[b + 2] = zl;
          const cb = (n * 4 + q) * 4;
          if (front) { lcol[cb] = 255; lcol[cb + 1] = 236; lcol[cb + 2] = 196; } else { lcol[cb] = 255; lcol[cb + 1] = 34; lcol[cb + 2] = 26; }
          lcol[cb + 3] = front ? la : Math.round(la * 0.85);
        }
      }
      n++;
    }
    nShown = n;
    return { k, night };
  }

  const ADDITIVE = { depthWriteEnabled: false, blend: true, blendColorOperation: 'add', blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one', blendAlphaOperation: 'add', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha' } as const;

  const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;

  /** The section glow: live level of service, or the DTVw baseline when the live feed is down. */
  function glowLayers(now: number, zoom: number): Layer[] {
    if (!net || zoom < 9.5) return [];
    if (now - darkAt > 5000 || now < darkAt) { dark = themeFor(new Date(now)).isDark; darkAt = now; }
    const live = liveNow();
    const ids = glowList();
    const N = net;
    const out: Layer[] = [];
    const zf = Math.min(1, Math.max(0, (zoom - 9.5) / 2)); // fade in from z9.5
    const blend = (dark ? ADDITIVE : NO_DEPTH_WRITE) as any;
    if (live) {
      const st = (i: number) => LOS_STYLE[(+live.los[i]) as Los] ?? LOS_STYLE[3];
      out.push(new PathLayer<number>({
        id: 'traffic-los', data: ids,
        getPath: (i) => N.draw[i] as any,
        getColor: (i) => { const x = st(i); return [...x.rgb, x.a[dark ? 0 : 1]] as [number, number, number, number]; },
        getWidth: (i) => st(i).w, widthUnits: 'meters', widthMinPixels: 1.6, widthMaxPixels: 9,
        capRounded: true, jointRounded: true, opacity: 0.85 * zf,
        pickable: true, parameters: blend,
        updateTriggers: { getColor: [live.at, dark], getWidth: live.at },
      }));
      // bright core on slow / jammed / closed sections, so trouble reads from far away
      // a stable array: a fresh one every frame made deck.gl re-tessellate every jammed path every frame
      if (!hotList || hotList.src !== ids || hotList.at !== live.at) hotList = { src: ids, at: live.at, ids: ids.filter((i) => live.los[i] !== '3' && live.los[i] !== '2') };
      const hot = hotList.ids;
      if (hot.length) out.push(new PathLayer<number>({
        id: 'traffic-los-core', data: hot,
        getPath: (i) => N.draw[i] as any,
        getColor: (i) => { const c = st(i).rgb; return [Math.min(255, c[0] + 40), Math.min(255, c[1] + 60), Math.min(255, c[2] + 60), 255] as [number, number, number, number]; },
        getWidth: 2.5, widthUnits: 'meters', widthMinPixels: 1, widthMaxPixels: 3,
        capRounded: true, opacity: (0.6 + 0.3 * (0.5 + 0.5 * Math.sin(now / 700))) * zf,
        pickable: true, parameters: blend,
        updateTriggers: { getColor: live.at },
      }));
    } else {
      const d = N.raw.segs.dtv;
      out.push(new PathLayer<number>({
        id: 'traffic-dtv', data: ids,
        getPath: (i) => N.draw[i] as any,
        getColor: (i) => [...BASE_RGB, Math.round(30 + 150 * Math.min(1, d[i] / 60_000))] as [number, number, number, number],
        getWidth: (i) => 4 + 10 * Math.min(1, d[i] / 60_000), widthUnits: 'meters', widthMinPixels: 1, widthMaxPixels: 8,
        capRounded: true, opacity: 0.8 * zf, pickable: true, parameters: blend,
      }));
    }
    if (selSeg >= 0 && N.draw[selSeg]) out.push(new PathLayer<number>({
      id: 'traffic-los-selected', data: [selSeg],
      getPath: (i) => N.draw[i] as any, getColor: [255, 255, 255, 235],
      getWidth: 6, widthUnits: 'meters', widthMinPixels: 3, widthMaxPixels: 10, capRounded: true, parameters: NO_DEPTH_WRITE,
    }));
    return out;
  }

  function layers(now: number): Layer[] {
    if (!map) return [];
    const zoom = map.getZoom();
    const out: Layer[] = glowLayers(now, zoom);
    if (zoom < MIN_ZOOM) { lastT = now; nShown = 0; return out; }
    const { k, night } = step(now, zoom);
    const n = nShown;
    if (!n) return out;
    const fade = Math.min(1, (zoom - MIN_ZOOM) / 0.5);
    out.push(new SimpleMeshLayer({
      id: 'traffic-cars', mesh: CAR_MESH as any,
      data: { length: n, attributes: {
        getPosition: { value: pos.subarray(0, n * 3), size: 3 },
        instanceModelMatrix: { value: mat.subarray(0, n * 12), size: 12 },
        getColor: { value: col.subarray(0, n * 4), size: 4, normalized: true },
      } } as any,
      material: false, opacity: fade,
    }));
    if (night > 0.02) {
      const lights = { length: n * 4, attributes: {
        getPosition: { value: lpos.subarray(0, n * 12), size: 3 },
        getFillColor: { value: lcol.subarray(0, n * 16), size: 4, normalized: true },
      } } as any;
      const r = 0.22 * Math.min(k, 2.2);
      const zf = Math.min(1, Math.max(0, (zoom - MIN_ZOOM) / 2.5)); // softer, smaller lights when zoomed out
      // soft bloom, then a bright core
      out.push(new ScatterplotLayer({
        id: 'traffic-light-glow', data: lights, getRadius: r * 7, radiusUnits: 'meters', radiusMinPixels: 1.4 + 1.6 * zf, radiusMaxPixels: 16,
        opacity: 0.3 * (0.3 + 0.7 * zf) * fade, stroked: false, parameters: ADDITIVE as any,
      }), new ScatterplotLayer({
        id: 'traffic-lights', data: lights, getRadius: r, radiusUnits: 'meters', radiusMinPixels: 0.7 + 0.5 * zf, radiusMaxPixels: 3.5,
        opacity: (0.6 + 0.35 * zf) * fade, stroked: false, parameters: ADDITIVE as any,
      }));
    }
    return out;
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Traffic',
    color: '#c8b89a',
    group: 'Move',
    // Off by default (perf pass, Dec 2026): the city-wide section glow (~18k paths, additive at night) plus up to
    // 2,200 simulated cars is one of the heavier layers; one tap in Layers turns it on, and that choice is remembered.
    visible: false,
    start(m) {
      map = m;
      m.on('moveend', () => schedule(350));
      m.on('sourcedata', (e: maplibregl.MapSourceDataEvent) => { if (e.sourceId === SRC && e.tile) schedule(900); });
      schedule(300);
      // the network (~400 kB) after first paint; live values every minute (server polls upstream every 3 min)
      setTimeout(() => void pollLive(), 2500);
      setInterval(() => void pollLive(), 60_000);
      (globalThis as { __traffic?: unknown }).__traffic = {
        stats: () => {
          const live = liveNow();
          const matched = graph.edges.filter((e) => e.sf >= 0 || e.sb >= 0).length;
          return {
            cars: cars.length, shown: nShown, target, edges: graph.edges.length, matchedEdges: matched,
            withVolume: graph.edges.filter((e) => e.dtv > 0).length, buildMs: Math.round(buildMs), matchMs: Math.round(matchMs), density: dens,
            sections: net?.raw.segs.gid.length ?? 0, live: !!live, liveAt: live?.at ?? null, changedAt: live?.changedAt ?? null,
            counts: live?.counts ?? null, liveError: liveEnv?.error ?? null,
          };
        },
        /** Debug: [lon, lat] of the section with this LOS char ('0'–'3', '7') nearest the view centre. */
        nearest: (ch: string) => {
          const live = liveNow();
          if (!live || !net || !map) return null;
          const c = map.getCenter();
          let best: [number, number] | null = null, bd = Infinity;
          for (let i = 0; i < net.mid.length; i++) {
            if (live.los[i] !== ch) continue;
            const d = Math.hypot(net.mid[i][0] - c.lng, (net.mid[i][1] - c.lat) * 1.6);
            if (d < bd) { bd = d; best = net.mid[i]; }
          }
          return best;
        },
      };
    },
    onStyleLoad() { schedule(900); },
    setVisible(v) {
      ctrl.visible = v;
      if (v) { schedule(100); void pollLive(); }
      else { cars.length = 0; nShown = 0; }
    },
    deckLayers(nowMs) { return ctrl.visible ? layers(nowMs) : []; },
    meta(): LayerMeta {
      const zoomedOut = (map?.getZoom() ?? 0) < MIN_ZOOM;
      const live = liveNow();
      const cars = zoomedOut ? 0 : nShown;
      const carNote = zoomedOut ? ' · zoom in to see cars' : '';
      const common = [
        { color: '#c4c7cb', label: 'Cars are simulated (no open per-vehicle data): count from yearly volumes × time of day, speed from the live feed' },
        { color: '#ffecc4', label: 'Headlights / taillights at night' },
        { color: '#6f7680', label: 'Roads © OpenStreetMap contributors, OpenFreeMap' },
      ];
      if (live && net) {
        const c = live.counts;
        const st = (l: Los) => hexOf(LOS_STYLE[l].rgb);
        return {
          updated: liveEnv?.updated ?? live.at,
          stale: false,
          error: null,
          simulated: false,
          summary: `Live (${(net.raw.segs.gid.length - c.none).toLocaleString('en')} road sections) + simulated cars${carNote}`,
          stats: { 'Jam / slow': c.jam + c.slow, Heavy: c.heavy, Closed: c.closed, 'Simulated cars': cars },
          legend: [
            { color: st(3), label: `${LOS_INFO[3].label} (live)`, count: c.free },
            { color: st(2), label: `${LOS_INFO[2].label} (live)`, count: c.heavy },
            { color: st(1), label: `${LOS_INFO[1].label} (live)`, count: c.slow },
            { color: st(0), label: `${LOS_INFO[0].label} (live)`, count: c.jam },
            { color: st(7), label: `${LOS_INFO[7].label} (live)`, count: c.closed },
            { color: '#8a8f96', label: `Updated ${berlinTime(live.changedAt)} · VIZ Berlin (VMZ / HERE)` },
            ...common,
          ],
        };
      }
      const base = net ? ` · ${net.raw.dtvYear} volumes` : '';
      return {
        updated: builtAt,
        stale: false,
        error: liveEnv?.error ?? (frozen() ? 'Live feed frozen: no value changed for over 30 min' : null),
        simulated: true,
        summary: `Simulated · ${dens.phrase}${base}${carNote}`,
        stats: { Traffic: dens.phrase, 'Simulated cars': cars, Density: `${Math.round(dens.value * 100)}%` },
        legend: [
          ...(net ? [{ color: hexOf(BASE_RGB), label: `Live feed unavailable: glow = average weekday volume ${net.raw.dtvYear} (Geoportal Berlin)` }] : []),
          { color: '#8a8f96', label: 'Density by Berlin time of day: quiet 1–5 h, peaks 7–9 h and 16–19 h' },
          ...common,
        ],
      };
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id ?? '';
      if (!id.startsWith('traffic-') || typeof info.object !== 'number' || !net) return null;
      const i = info.object;
      const N = net, raw = N.raw.segs;
      const live = liveNow();
      const name = raw.name[i] >= 0 ? N.raw.names[raw.name[i]] : CATEGORY_LABEL[raw.cat[i]] ?? 'Road';
      const m = midOf(decodePath(raw.path[i]));
      const heading = m ? COMPASS[Math.round(((Math.atan2(m.dx, m.dy) * 180) / Math.PI + 360) / 45) % 8] : null;
      const fields: [string, string][] = [];
      let subtitle = '', color = hexOf(BASE_RGB);
      const ch = live?.los[i];
      if (live && ch && ch !== '-') {
        const l = +ch as Los;
        color = hexOf(LOS_STYLE[l].rgb);
        const v = live.v[i];
        subtitle = `${LOS_INFO[l].label} · live`;
        fields.push(['Traffic', `${LOS_INFO[l].label} (${LOS_INFO[l].de})`]);
        if (l !== 7 && v >= 0) fields.push(['Speed', `${v} km/h${raw.ff[i] ? ` · free flow ${raw.ff[i]} km/h` : ''}`]);
        // the feed carries no timestamp: this is when our server last saw any value change (polled every 3 min)
        fields.push(['Live as of', `${berlinTime(live.changedAt)} (VIZ feed, ~3 min)`]);
      } else {
        subtitle = live ? 'No live value for this section' : 'Live feed unavailable';
      }
      if (raw.dtv[i] > 0) fields.push(['Yearly average', `${raw.dtv[i].toLocaleString('en')} vehicles per weekday (both directions, DTVw ${N.raw.dtvYear})`]);
      if (heading) fields.push(['Direction', heading]);
      fields.push(['Road', CATEGORY_LABEL[raw.cat[i]] ?? 'Road']);
      fields.push(['Cars on the map', 'simulated from volume × time of day, at the live speed']);
      fields.push(['Source', `Verkehrslage: VIZ Berlin (VMZ / HERE)${raw.dtv[i] > 0 ? `; volume: Geoportal Berlin DTVw ${N.raw.dtvYear} (dl-de/zero-2.0)` : ''}`]);
      const gid = raw.gid[i];
      return {
        kind: 'other',
        key: `traffic:${gid}`,
        title: name,
        subtitle,
        color,
        fields,
        position: () => (net === N ? N.mid[i] : null),
      };
    },
    setSelected(key) {
      selSeg = -1;
      if (key?.startsWith('traffic:') && net) selSeg = net.raw.segs.gid.indexOf(+key.slice(8));
    },
  };
  return ctrl;
}
