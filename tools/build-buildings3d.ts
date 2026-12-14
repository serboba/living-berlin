// Official 3D buildings (pilot): Berlin's LoD2 CityGML → compact per-tile triangle meshes for the web map.
//
//   npx tsx tools/build-buildings3d.ts [--bbox minLon,minLat,maxLon,maxLat] [--out data/buildings3d] [--keep-raw]
//
// Source: "3D-Gebäudemodelle im Level of Detail 2 (LoD 2)", Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen
// Berlin, ATOM feed https://gdi.berlin.de/data/a_lod2/atom/ (1 × 1 km tiles, CityGML 1.0, EPSG:25833 + DHHN2016
// heights, licence Datenlizenz Deutschland – Zero – 2.0). Untextured; roof shapes are generalised standard roof forms.
//
// Steps (all in this file, no native tools):
//  1. Pick the 1 km UTM tiles (LoD2_<E km>_<N km>.zip) that cover the bbox; download each zip (≈6 MB) into
//     <out>/raw/ and read the single CityGML file (≈55 MB) out of it.
//  2. Parse every bldg:Building (with its bldg:BuildingPart children): WallSurface, RoofSurface and GroundSurface
//     polygons (gml:posList, exterior + interior rings). ClosureSurfaces (virtual faces between parts) are skipped.
//  3. Keep buildings whose footprint centre lies inside the pilot (see osmSplit), minus bridges (function 53001_*). Ground height = lowest GroundSurface vertex of the
//     building (all parts); the map has no terrain, so every z becomes "metres above this building's ground".
//  4. Triangulate each polygon (Newell normal → 2D projection → earcut with holes), flat normal per polygon.
//  5. Reproject EPSG:25833 → WGS84 (Krüger series, exact to < 1 mm) and express positions as metres east/north of
//     the tile centre (what deck.gl's METER_OFFSETS expects), quantised to 1/32 m.
//  6. Write one gzipped binary per tile + index.json (tile origins, counts, and the OpenStreetMap building ids
//     inside the bbox, which the web layer hides so the OSM extrusions don't z-fight with the official model).
//  7. Delete the raw zips (unless --keep-raw).
//
// Binary layout per tile (little endian, before gzip): Int16 pos[n*4] (x, y, z, 0; ×1/32 m) | Int8 normal[n*4]
// (x, y, z ×127, kind) | Uint8 attr[n*4] (seed, height m, pitched roof 0/1, material) | Uint32 index[m].
// kind: 0 wall, 1 flat roof, 2 pitched roof.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import unzipper from 'unzipper';

export const ATOM_BASE = 'https://gdi.berlin.de/data/a_lod2/atom/';
const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental)';
/** Pilot: Brandenburger Tor / Reichstag → Unter den Linden → Museumsinsel → Alexanderplatz. */
export const PILOT_BBOX: [number, number, number, number] = [13.372, 52.5115, 13.4165, 52.5255];
export const POS_SCALE = 32; // units per metre
/** AdV function 53001_* = Bauwerk im Verkehrsbereich (bridges: flat 1 m slabs that would cover the map's bridge roads). */
const SKIP_FUNCTION = /^53001_/;

// ---------------------------------------------------------------- UTM zone 33N (ETRS89 / GRS80), Krüger series
const A = 6378137, F = 1 / 298.257222101, K0 = 0.9996, LON0 = 15, FE = 500000;
const N_ = F / (2 - F);
const AA = (A / (1 + N_)) * (1 + N_ ** 2 / 4 + N_ ** 4 / 64);
const ALPHA = [N_ / 2 - (2 / 3) * N_ ** 2 + (5 / 16) * N_ ** 3, (13 / 48) * N_ ** 2 - (3 / 5) * N_ ** 3, (61 / 240) * N_ ** 3];
const BETA = [N_ / 2 - (2 / 3) * N_ ** 2 + (37 / 96) * N_ ** 3, (1 / 48) * N_ ** 2 + (1 / 15) * N_ ** 3, (17 / 480) * N_ ** 3];
const DELTA = [2 * N_ - (2 / 3) * N_ ** 2 - 2 * N_ ** 3, (7 / 3) * N_ ** 2 - (8 / 5) * N_ ** 3, (56 / 15) * N_ ** 3];
const D2R = Math.PI / 180;

export function lonLatToUtm33(lon: number, lat: number): [number, number] {
  const phi = lat * D2R, lam = (lon - LON0) * D2R;
  const e = Math.sqrt(F * (2 - F));
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam)), eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let x = eta, y = xi;
  for (let j = 1; j <= 3; j++) {
    x += ALPHA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    y += ALPHA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  return [FE + K0 * AA * x, K0 * AA * y];
}

export function utm33ToLonLat(E: number, N: number): [number, number] {
  const xi = N / (K0 * AA), eta = (E - FE) / (K0 * AA);
  let xp = xi, ep = eta;
  for (let j = 1; j <= 3; j++) {
    xp -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += DELTA[j - 1] * Math.sin(2 * j * chi);
  const lam = Math.atan2(Math.sinh(ep), Math.cos(xp));
  return [LON0 + lam / D2R, phi / D2R];
}

// ---------------------------------------------------------------- CityGML parsing (string scanning, no DOM)
interface Poly { rings: number[][]; kind: 'wall' | 'roof' | 'ground' }
export interface Bldg { id: string; fn: string; height: number; roofType: string; polys: Poly[] }

const SURF_RE = /<bldg:(WallSurface|RoofSurface|GroundSurface|ClosureSurface|OuterCeilingSurface|OuterFloorSurface)\b[\s\S]*?<\/bldg:\1>/g;
const POLY_RE = /<gml:Polygon\b[\s\S]*?<\/gml:Polygon>/g;
const POSLIST_RE = /<gml:(exterior|interior)>[\s\S]*?<gml:posList[^>]*>([^<]*)<\/gml:posList>/g;

export function parseBuildings(xml: string): Bldg[] {
  const out: Bldg[] = [];
  const re = /<bldg:Building gml:id="([^"]+)">([\s\S]*?)<\/bldg:Building>/g;
  for (let m; (m = re.exec(xml)); ) {
    const body = m[2];
    const num = (tag: string) => { const r = new RegExp(`<bldg:${tag}[^>]*>([^<]*)<`).exec(body); return r ? r[1].trim() : ''; };
    const polys: Poly[] = [];
    for (const s of body.matchAll(SURF_RE)) {
      const k = s[1];
      const kind = k === 'WallSurface' ? 'wall' : k === 'RoofSurface' || k === 'OuterCeilingSurface' ? 'roof' : k === 'GroundSurface' ? 'ground' : null;
      if (!kind) continue;
      for (const p of s[0].matchAll(POLY_RE)) {
        const rings: number[][] = [];
        for (const r of p[0].matchAll(POSLIST_RE)) {
          const v = r[2].trim().split(/\s+/).map(Number);
          if (v.length >= 12 && (r[1] === 'exterior' || rings.length)) rings.push(v);
        }
        if (rings.length) polys.push({ rings, kind });
      }
    }
    // measuredHeight of the building or (if split into parts) the tallest part
    const heights = [...body.matchAll(/<bldg:measuredHeight[^>]*>([^<]*)</g)].map((h) => Number(h[1]));
    out.push({ id: m[1], fn: num('function'), height: Math.max(0, ...heights.filter(Number.isFinite)), roofType: num('roofType'), polys });
  }
  return out;
}

// ---------------------------------------------------------------- triangulation
type Earcut = (data: ArrayLike<number>, holes?: number[], dim?: number) => number[];

/** Newell normal of a 3D ring (x, y, z triplets; last point may repeat the first). */
export function newell(r: number[]): [number, number, number] {
  let nx = 0, ny = 0, nz = 0;
  const n = r.length / 3;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [x0, y0, z0] = [r[i * 3], r[i * 3 + 1], r[i * 3 + 2]];
    const [x1, y1, z1] = [r[j * 3], r[j * 3 + 1], r[j * 3 + 2]];
    nx += (y0 - y1) * (z0 + z1);
    ny += (z0 - z1) * (x0 + x1);
    nz += (x0 - x1) * (y0 + y1);
  }
  const l = Math.hypot(nx, ny, nz);
  return l > 1e-9 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

/** Triangles (as flat xyz triplets) of one planar polygon with holes, wound counter-clockwise around `normal`. */
export function triangulate(earcut: Earcut, rings: number[][], normal: [number, number, number]): number[] {
  // drop the closing point of each ring
  const rs = rings.map((r) => (r.length >= 6 && r[0] === r[r.length - 3] && r[1] === r[r.length - 2] && r[2] === r[r.length - 1] ? r.slice(0, -3) : r));
  const [nx, ny, nz] = normal;
  // 2D basis on the plane
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const up: [number, number, number] = az < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = up[1] * nz - up[2] * ny, uy = up[2] * nx - up[0] * nz, uz = up[0] * ny - up[1] * nx;
  const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
  void ax; void ay;
  const flat: number[] = [], pts: number[] = [], holes: number[] = [];
  for (const r of rs) {
    if (pts.length) holes.push(pts.length / 3);
    for (let i = 0; i < r.length; i += 3) {
      flat.push(r[i] * ux + r[i + 1] * uy + r[i + 2] * uz, r[i] * vx + r[i + 1] * vy + r[i + 2] * vz);
      pts.push(r[i], r[i + 1], r[i + 2]);
    }
  }
  const idx = earcut(flat, holes, 2);
  const tri: number[] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    // make the winding agree with the normal
    const e1 = [pts[b * 3] - pts[a * 3], pts[b * 3 + 1] - pts[a * 3 + 1], pts[b * 3 + 2] - pts[a * 3 + 2]];
    const e2 = [pts[c * 3] - pts[a * 3], pts[c * 3 + 1] - pts[a * 3 + 1], pts[c * 3 + 2] - pts[a * 3 + 2]];
    const d = (e1[1] * e2[2] - e1[2] * e2[1]) * nx + (e1[2] * e2[0] - e1[0] * e2[2]) * ny + (e1[0] * e2[1] - e1[1] * e2[0]) * nz;
    for (const k of d >= 0 ? [a, b, c] : [a, c, b]) tri.push(pts[k * 3], pts[k * 3 + 1], pts[k * 3 + 2]);
  }
  return tri;
}

// ---------------------------------------------------------------- landmarks
// LoD2 roofs are generalised standard forms, so a few landmarks get a named material (attr byte 3, see the web
// layer's shader: no procedural windows, own colour) and two get hand-made geometry the model lacks:
// the Fernsehturm (LoD2: an 18 m cylinder; here a lathe of the real profile with the 32 m steel sphere and antenna)
// and the Reichstag's glass dome (not in LoD2). Ids are the cadastral building ids (gml:id), stable across updates.
export const MAT = { none: 0, sandstone: 1, copper: 2, brick: 3, concrete: 4, steel: 5, glass: 6 } as const;
interface Landmark { name: string; id: string; wall?: number; roof?: number; lathe?: { profile: [number, number][]; mat: number; base?: number; centre?: [number, number] }[]; dropModel?: boolean }
const sphere = (zc: number, r: number, n = 14): [number, number][] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = -Math.PI / 2 + (Math.PI * i) / n; return [zc + r * Math.sin(a), r * Math.cos(a)] as [number, number]; });
export const LANDMARKS: Landmark[] = [
  {
    name: 'Fernsehturm', id: 'DEBE01YYK0000B8a', dropModel: true,
    lathe: [
      // shaft (z, radius): 32 m wide at the foot, about 9 m under the sphere
      { mat: MAT.concrete, profile: [[0, 16.5], [8, 14], [30, 11.2], [80, 8.4], [150, 6.4], [198, 5.4], [228, 5.0], [249, 4.6], [250, 2.4]] },
      { mat: MAT.steel, profile: sphere(212, 16) },
      { mat: MAT.concrete, profile: [[250, 2.4], [290, 1.7], [330, 1.1], [368, 0.35], [368.03, 0]] },
    ],
  },
  {
    name: 'Berliner Dom', id: 'DEBE01YYK000000D', wall: MAT.sandstone, roof: MAT.copper,
    // LoD2 stops at the 43 m roof; add the drum, the copper main dome and the lantern (top ≈ 114 m)
    lathe: [
      { mat: MAT.sandstone, profile: [[38, 17], [62, 17], [62.01, 0]] },
      { mat: MAT.copper, profile: [[62, 16.5], ...Array.from({ length: 10 }, (_, i) => { const t = (i + 1) / 10; return [62 + 34 * Math.sin((t * Math.PI) / 2), 16.5 * Math.cos((t * Math.PI) / 2) + 2.5 * t] as [number, number]; }), [96, 2.5], [108, 2.2], [114, 0]] },
    ],
  },
  { name: 'Rotes Rathaus', id: 'DEBE01YYK00000wg', wall: MAT.brick },
  { name: 'Brandenburger Tor', id: 'DEBE01YYK0001xqy', wall: MAT.sandstone, roof: MAT.copper },
  {
    name: 'Reichstag', id: 'DEBE01YYK0002MCN', wall: MAT.sandstone,
    // dome: 40 m across, top 47 m above the ground, centred on the building
    lathe: [{ mat: MAT.glass, base: 0, profile: Array.from({ length: 11 }, (_, i) => { const t = i / 10; return [24 + 23.5 * Math.sin((t * Math.PI) / 2), 20 * Math.cos((t * Math.PI) / 2)] as [number, number]; }) }],
  },
];
const LANDMARK_BY_ID = new Map(LANDMARKS.map((l) => [l.id, l]));

/** Surface of revolution around (cx, cy): triangles (x, y, z in the source CRS, z above `ground`) + per-vertex normals. */
export function lathe(cx: number, cy: number, ground: number, profile: [number, number][], seg = 32) {
  const tri: number[] = [], nrm: number[] = [];
  for (let k = 0; k + 1 < profile.length; k++) {
    const [z0, r0] = profile[k], [z1, r1] = profile[k + 1];
    const dz = z1 - z0, dr = r1 - r0, l = Math.hypot(dz, dr) || 1;
    const nr = dz / l, nz = -dr / l; // outward normal in the (radius, z) plane
    for (let i = 0; i < seg; i++) {
      const a0 = (2 * Math.PI * i) / seg, a1 = (2 * Math.PI * (i + 1)) / seg;
      const v = (a: number, z: number, r: number) => [cx + r * Math.cos(a), cy + r * Math.sin(a), ground + z, Math.cos(a) * nr, Math.sin(a) * nr, nz];
      const q = [v(a0, z0, r0), v(a1, z0, r0), v(a1, z1, r1), v(a0, z1, r1)];
      for (const t of [[0, 1, 2], [0, 2, 3]]) for (const j of t) { tri.push(q[j][0], q[j][1], q[j][2]); nrm.push(q[j][3], q[j][4], q[j][5]); }
    }
  }
  return { tri, nrm };
}

// ---------------------------------------------------------------- mesh building
export interface TileMesh { pos: Int16Array; nrm: Int8Array; attr: Uint8Array; idx: Uint32Array; buildings: number }

function hash32(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Local metres east/north of the origin for a UTM point: exact reprojection, then the local tangent plane. */
function makeLocal(origin: [number, number]) {
  const [lon0, lat0] = origin;
  const R = 6378137;
  const mx = (D2R * R) * Math.cos(lat0 * D2R), my = D2R * R;
  return (E: number, N: number): [number, number] => {
    const [lon, lat] = utm33ToLonLat(E, N);
    return [(lon - lon0) * mx, (lat - lat0) * my];
  };
}

/** Pitched-roof class for the shader: 0 flat, 1 pitched. AdV roofType 1000 = Flachdach. */
const isFlatRoof = (roofType: string) => roofType === '1000' || roofType === '';

export function buildTileMesh(earcut: Earcut, buildings: Bldg[], origin: [number, number]): TileMesh {
  const toLocal = makeLocal(origin);
  const P: number[] = [], Nn: number[] = [], At: number[] = [], I: number[] = [];
  const key = new Map<string, number>();
  for (const b of buildings) {
    let ground = Infinity;
    for (const p of b.polys) if (p.kind === 'ground') for (let i = 2; i < p.rings[0].length; i += 3) ground = Math.min(ground, p.rings[0][i]);
    if (!Number.isFinite(ground)) for (const p of b.polys) for (let i = 2; i < p.rings[0].length; i += 3) ground = Math.min(ground, p.rings[0][i]);
    if (!Number.isFinite(ground)) continue;
    const seed = hash32(b.id) & 255;
    const flatRoof = isFlatRoof(b.roofType);
    const hM = Math.min(255, Math.round(b.height));
    key.clear(); // vertices are shared within a building only
    const lm = LANDMARK_BY_ID.get(b.id);
    const emit = (x: number, y: number, z: number, n: number[], kind: number, mat: number) => {
      const q = [Math.round(x * POS_SCALE), Math.round(y * POS_SCALE), Math.round(z * POS_SCALE)];
      if (q.some((v) => v < -32767 || v > 32767)) throw new Error(`vertex out of Int16 range in ${b.id}: ${q}`);
      const nq = [Math.round(n[0] * 127), Math.round(n[1] * 127), Math.round(n[2] * 127)];
      const k = `${q[0]},${q[1]},${q[2]},${nq[0]},${nq[1]},${nq[2]},${kind},${mat}`;
      let vi = key.get(k);
      if (vi === undefined) {
        vi = P.length / 4;
        key.set(k, vi);
        P.push(q[0], q[1], q[2], 0);
        Nn.push(nq[0], nq[1], nq[2], kind);
        At.push(seed, hM, flatRoof ? 0 : 1, mat);
      }
      I.push(vi);
    };
    if (lm?.lathe) {
      let sx = 0, sy = 0, c = 0;
      for (const p of b.polys) if (p.kind === 'ground') for (let i = 0; i < p.rings[0].length; i += 3) { sx += p.rings[0][i]; sy += p.rings[0][i + 1]; c++; }
      for (const part of lm.lathe) {
        const { tri, nrm } = lathe(sx / c, sy / c, 0, part.profile);
        for (let i = 0; i < tri.length; i += 3) {
          const [x, y] = toLocal(tri[i], tri[i + 1]);
          emit(x, y, tri[i + 2], [nrm[i], nrm[i + 1], nrm[i + 2]], 0, part.mat);
        }
      }
      if (lm.dropModel) continue;
    }
    for (const p of b.polys) {
      if (p.kind === 'ground') continue;
      // reproject first (the plane is then in local metres)
      const rings = p.rings.map((r) => {
        const o: number[] = [];
        for (let i = 0; i < r.length; i += 3) { const [x, y] = toLocal(r[i], r[i + 1]); o.push(x, y, r[i + 2] - ground); }
        return o;
      });
      const n = newell(rings[0]);
      if (n[0] === 0 && n[1] === 0 && n[2] === 0) continue;
      // RoofSurfaces that are actually vertical (dormer cheeks etc.) are walls for shading purposes
      const kind = p.kind === 'wall' || Math.abs(n[2]) < 0.2 ? 0 : flatRoof || n[2] > 0.985 ? 1 : 2;
      const tri = triangulate(earcut, rings, n);
      const mat = (kind === 0 ? lm?.wall : lm?.roof) ?? MAT.none;
      for (let i = 0; i < tri.length; i += 3) emit(tri[i], tri[i + 1], tri[i + 2], n, kind, mat);
    }
  }
  return { pos: Int16Array.from(P), nrm: Int8Array.from(Nn), attr: Uint8Array.from(At), idx: Uint32Array.from(I), buildings: buildings.length };
}

export function encodeTile(m: TileMesh): Buffer {
  return Buffer.concat([Buffer.from(m.pos.buffer), Buffer.from(m.nrm.buffer), Buffer.from(m.attr.buffer), Buffer.from(m.idx.buffer)]);
}

// ---------------------------------------------------------------- OSM buildings to hide (OpenFreeMap tiles)
// OpenFreeMap merges neighbouring OSM buildings with the same heights into one (multi)polygon feature, often a whole
// block, and MapLibre can only hide whole features. So the edge of the pilot follows those features: a z14 feature
// is hidden when most of its area lies inside the bbox, and the LoD2 set is then made to match (buildings under a
// hidden feature are kept even just outside the bbox; buildings under a kept feature are dropped even inside it).
// z13 tiles (shown between zoom 13 and 14) merge differently; their features are hidden by centroid.
type Ring = number[][];
export interface OsmSplit { hideIds: number[]; hidden: Ring[]; kept: Ring[] }

function ringArea(r: Ring) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; }
function ringCentroid(r: Ring): [number, number] { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; }
export function inRing(r: Ring, x: number, y: number) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}

async function osmSplit(bbox: [number, number, number, number]): Promise<OsmSplit> {
  const { VectorTile } = await import('@mapbox/vector-tile' as string);
  const { PbfReader } = await import('pbf' as string);
  const tj = (await (await fetch('https://tiles.openfreemap.org/planet', { headers: { 'User-Agent': USER_AGENT } })).json()) as { tiles: string[] };
  const inBox = (x: number, y: number) => x >= bbox[0] && x <= bbox[2] && y >= bbox[1] && y <= bbox[3];
  const hide = new Set<number>(), hidden: Ring[] = [], kept: Ring[] = [];
  const pad = 0.006; // ~400 m: features reaching in from outside
  for (const z of [13, 14]) {
    const n = 2 ** z;
    const tx = (lon: number) => Math.floor(((lon + 180) / 360) * n);
    const ty = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D2R) + 1 / Math.cos(lat * D2R)) / Math.PI) / 2) * n);
    const seen = new Set<number>();
    for (let x = tx(bbox[0] - pad); x <= tx(bbox[2] + pad); x++) {
      for (let y = ty(bbox[3] + pad); y <= ty(bbox[1] - pad); y++) {
        const url = tj.tiles[0].replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
        const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
        if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
        const L = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer()))).layers.building;
        for (let i = 0; L && i < L.length; i++) {
          const f = L.feature(i);
          if (typeof f.id !== 'number' || seen.has(f.id)) continue; // features cut by tile edges: judge the first copy
          seen.add(f.id);
          const g = f.toGeoJSON(x, y, z).geometry as { type: string; coordinates: unknown };
          const polys = (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) as Ring[][];
          let aIn = 0, aAll = 0;
          for (const p of polys) {
            const a = Math.abs(ringArea(p[0]));
            const [cx, cy] = ringCentroid(p[0]);
            aAll += a;
            if (inBox(cx, cy)) aIn += a;
          }
          if (!aAll) continue;
          const isHidden = aIn / aAll >= 0.5;
          if (isHidden) hide.add(f.id);
          if (z === 14) for (const p of polys) (isHidden ? hidden : kept).push(p[0]);
        }
      }
    }
  }
  return { hideIds: [...hide].sort((a, b) => a - b), hidden, kept };
}

/** Is a LoD2 building (footprint centre lon/lat) part of the pilot, given the OSM split? */
export function inPilot(lon: number, lat: number, bbox: [number, number, number, number], osm: OsmSplit) {
  const hit = (rings: Ring[]) => rings.some((r) => inRing(r, lon, lat));
  if (hit(osm.hidden)) return true;
  const inside = lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
  return inside && !hit(osm.kept);
}

// ---------------------------------------------------------------- main
async function download(url: string, file: string) {
  if (fs.existsSync(file)) return;
  const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

async function readCityGml(zipFile: string): Promise<string> {
  const dir = await unzipper.Open.file(zipFile);
  const entry = dir.files.find((f) => /\.(xml|gml)$/i.test(f.path));
  if (!entry) throw new Error(`no CityGML in ${zipFile}`);
  return (await entry.buffer()).toString('utf8');
}

function footprintCentre(b: Bldg): [number, number] | null {
  let sx = 0, sy = 0, c = 0;
  for (const p of b.polys) if (p.kind === 'ground') for (let i = 0; i < p.rings[0].length; i += 3) { sx += p.rings[0][i]; sy += p.rings[0][i + 1]; c++; }
  if (!c) for (const p of b.polys) for (let i = 0; i < p.rings[0].length; i += 3) { sx += p.rings[0][i]; sy += p.rings[0][i + 1]; c++; }
  return c ? [sx / c, sy / c] : null;
}

async function main() {
  const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const bbox = (arg('--bbox')?.split(',').map(Number) ?? PILOT_BBOX) as [number, number, number, number];
  const out = arg('--out') ?? 'data/buildings3d';
  const raw = path.join(out, 'raw');
  fs.mkdirSync(raw, { recursive: true });
  const earcut: Earcut = (await import('earcut' as string)).default;

  process.stdout.write('OSM buildings in the pilot (OpenFreeMap z13/z14)… ');
  const osm = await osmSplit(bbox);
  console.log(`${osm.hideIds.length} features hidden`);
  // the tiles must also cover hidden OSM blocks that reach out of the bbox
  const ext = [...bbox] as [number, number, number, number];
  for (const r of osm.hidden) for (const [x, y] of r) { ext[0] = Math.min(ext[0], x); ext[1] = Math.min(ext[1], y); ext[2] = Math.max(ext[2], x); ext[3] = Math.max(ext[3], y); }
  const corners = [[ext[0], ext[1]], [ext[0], ext[3]], [ext[2], ext[1]], [ext[2], ext[3]]].map(([lon, lat]) => lonLatToUtm33(lon, lat));
  const [e0, e1] = [Math.floor(Math.min(...corners.map((c) => c[0])) / 1000), Math.floor(Math.max(...corners.map((c) => c[0])) / 1000)];
  const [n0, n1] = [Math.floor(Math.min(...corners.map((c) => c[1])) / 1000), Math.floor(Math.max(...corners.map((c) => c[1])) / 1000)];
  const tiles: { id: string; file: string; origin: [number, number]; buildings: number; vertices: number; triangles: number; bytes: number; rawBytes: number }[] = [];
  const t0 = Date.now();
  for (let e = e0; e <= e1; e++) {
    for (let n = n0; n <= n1; n++) {
      const id = `${e}_${n}`;
      const zip = path.join(raw, `LoD2_${id}.zip`);
      process.stdout.write(`tile ${id}: download… `);
      await download(`${ATOM_BASE}LoD2_${id}.zip`, zip);
      const rawBytes = fs.statSync(zip).size;
      const all = parseBuildings(await readCityGml(zip));
      const inside = all.filter((b) => {
        if (SKIP_FUNCTION.test(b.fn)) return false;
        const c = footprintCentre(b);
        if (!c) return false;
        const [lon, lat] = utm33ToLonLat(c[0], c[1]);
        return inPilot(lon, lat, bbox, osm);
      });
      process.stdout.write(`${all.length} buildings, ${inside.length} in pilot… `);
      if (!inside.length) { console.log('skip'); if (!process.argv.includes('--keep-raw')) fs.rmSync(zip); continue; }
      const origin = utm33ToLonLat(e * 1000 + 500, n * 1000 + 500);
      const mesh = buildTileMesh(earcut, inside, origin);
      const gz = zlib.gzipSync(encodeTile(mesh), { level: 9 });
      const file = `${id}.bin.gz`;
      fs.writeFileSync(path.join(out, file), gz);
      const vertices = mesh.pos.length / 4, triangles = mesh.idx.length / 3;
      tiles.push({ id, file, origin: [+origin[0].toFixed(7), +origin[1].toFixed(7)], buildings: inside.length, vertices, triangles, bytes: gz.length, rawBytes });
      console.log(`${vertices} vertices, ${triangles} triangles → ${(gz.length / 1e6).toFixed(2)} MB`);
      if (!process.argv.includes('--keep-raw')) fs.rmSync(zip);
    }
  }
  const index = {
    version: 1,
    built: new Date().toISOString(),
    source: '3D-Gebäudemodelle LoD2, Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin (dl-de/zero-2-0)',
    sourceUrl: ATOM_BASE,
    bbox,
    posScale: POS_SCALE,
    tiles,
    osmHide: osm.hideIds,
  };
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index));
  if (!process.argv.includes('--keep-raw')) fs.rmSync(raw, { recursive: true, force: true });
  const total = tiles.reduce((a, t) => a + t.bytes, 0);
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${tiles.length} tiles, ${tiles.reduce((a, t) => a + t.buildings, 0)} buildings, ${(total / 1e6).toFixed(2)} MB → ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build-buildings3d.ts')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
