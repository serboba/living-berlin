// Simulated car traffic. Live floating-car data is not available as open data in Berlin (CLAUDE.md §4.8), so this
// layer is a SIMULATION and says so everywhere it is shown: cars drive on the real main roads (motorway, trunk,
// primary, secondary and a few tertiary) taken from the base map's OpenFreeMap / OpenMapTiles vector tiles, with a
// density that follows Berlin local time (near empty 01–05, peaks 07–09 and 16–19 on weekdays, lower at weekends;
// see _traffic-sim.ts). At night every car carries warm headlights and red taillights, so streets read as rivers of
// light; by day they are just small, muted cars, kept visually below public transport.
//
// Road extraction: map.querySourceFeatures on the base map's 'transportation' layer (debounced on move / tile load).
// Each tile's lines are clipped to the tile's own bounds (tiles carry a buffer, so neighbours overlap), tiles whose
// ancestor is also loaded are dropped (MapLibre shows parents while children load), and line ends are snapped into
// a small graph so cars can continue onto the next way. Cars are placed by weighted sampling: road length × cars per
// km for the class × time-of-day density × a falloff around the view centre, capped at MAX_CARS.
//
// Performance: car state lives in plain objects (a few thousand), render attributes in typed arrays refilled in
// place every frame and handed to deck.gl as binary attributes (same pattern as transit.ts). Not pickable.
import type { Layer } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import { SRC } from '../../map/layers.ts';
import { themeFor } from '../../map/style.ts';
import { carsPerKm, densityAt, PROFILES, speedMs, type Density, type RoadClass } from './_traffic-sim.ts';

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
      edges.push({ key, xy, cum, len: L, cls, oneway: ow, a, b, fall: 1 / (1 + d * d * d) });
    }
  }
  const nodes: number[][] = Array.from({ length: nodeXY.length / 2 }, () => []);
  edges.forEach((e, i) => { nodes[e.a].push(i); if (e.b !== e.a) nodes[e.b].push(i); });
  return { edges, nodes, cumW: new Float64Array(edges.length), totalW: 0 };
}

/** Spawn weights at a density: length × cars/km × directions × falloff. Returns the expected car count. */
function weigh(g: Graph, dens: number): number {
  let w = 0;
  g.edges.forEach((e, i) => {
    w += (e.len / 1000) * carsPerKm(CLASSES[e.cls], dens) * (e.oneway ? 1 : 2) * e.fall;
    g.cumW[i] = w;
  });
  g.totalW = w;
  return w;
}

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
  let buildMs = 0;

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
    const dir: 1 | -1 = E.oneway === 1 ? 1 : E.oneway === -1 ? -1 : Math.random() < 0.5 ? 1 : -1;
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
      const w = PROFILES[CLASSES[F.cls]].perKm * (0.15 + Math.max(0, cos) ** 3 * 3) * (0.3 + 0.7 * F.fall);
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
    target = Math.min(MAX_CARS, Math.round(weigh(g, dens.value)));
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
      if (graph.edges.length) target = Math.min(MAX_CARS, Math.round(weigh(graph, dens.value)));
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
      const v = speedMs(CLASSES[E.cls], dens.value) * c.vf;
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

  function layers(now: number): Layer[] {
    if (!map) return [];
    const zoom = map.getZoom();
    if (zoom < MIN_ZOOM) { lastT = now; nShown = 0; return []; }
    const { k, night } = step(now, zoom);
    const n = nShown;
    if (!n) return [];
    const fade = Math.min(1, (zoom - MIN_ZOOM) / 0.5);
    const out: Layer[] = [];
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
    label: 'Traffic (simulated)',
    color: '#c8b89a',
    group: 'Move',
    visible: true,
    start(m) {
      map = m;
      m.on('moveend', () => schedule(350));
      m.on('sourcedata', (e: maplibregl.MapSourceDataEvent) => { if (e.sourceId === SRC && e.tile) schedule(900); });
      schedule(300);
      (globalThis as { __traffic?: unknown }).__traffic = { stats: () => ({ cars: cars.length, shown: nShown, target, edges: graph.edges.length, buildMs: Math.round(buildMs), density: dens }) };
    },
    onStyleLoad() { schedule(900); },
    setVisible(v) {
      ctrl.visible = v;
      if (v) schedule(100);
      else { cars.length = 0; nShown = 0; }
    },
    deckLayers(nowMs) { return ctrl.visible ? layers(nowMs) : []; },
    meta(): LayerMeta {
      const zoomedOut = (map?.getZoom() ?? 0) < MIN_ZOOM;
      return {
        updated: builtAt,
        stale: false,
        simulated: true,
        summary: `Simulated · ${dens.phrase}${zoomedOut ? ' · zoom in to see cars' : ''}`,
        stats: { Traffic: dens.phrase, 'Simulated cars': zoomedOut ? 0 : nShown, Density: `${Math.round(dens.value * 100)}%` },
        legend: [
          { color: '#c4c7cb', label: 'Simulated cars on main roads (not live data)' },
          { color: '#ffecc4', label: 'Headlights at night' },
          { color: '#ff2a20', label: 'Taillights at night' },
          { color: '#8a8f96', label: 'Density by Berlin time of day: quiet 1–5 h, peaks 7–9 h and 16–19 h' },
          { color: '#6f7680', label: 'Roads © OpenStreetMap contributors, OpenFreeMap' },
        ],
      };
    },
  };
  return ctrl;
}
