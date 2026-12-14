// Landmarks in 3D: detailed models of Berlin's iconic buildings, city-wide, from real data.
//
//   npx tsx tools/build-landmarks3d.ts [--refresh]      (npm run build-landmarks3d)
//
// Output: web/src/assets/landmarks3d.bin.gz (committed: curated, ~1 MB, stable; format in shared/landmarks3d.ts)
// and data/landmarks3d/report.json (per-landmark sources, heights and checks). Downloads are cached under
// data/landmarks3d/cache/ (gitignored); --refresh fetches the OSM data again.
//
// Sources, per landmark (see DEFS):
//  - OpenStreetMap building:part ways/relations ("Simple 3D buildings": height, min_height, roof:shape, roof:height,
//    roof:orientation, roof:direction, building:colour, roof:colour, *:material), fetched with ONE Overpass query
//    (maps.mail.ru mirror) and cached. Roofs are generated procedurally by tools/landmark-geom.ts.
//  - Berlin's official LoD2 model (gdi.berlin.de ATOM, 1 km tiles, the same source as tools/build-buildings3d.ts):
//    a) fills part heights OSM lacks and raises domes OSM maps too low (sampled from the LoD2 roof surfaces);
//    b) is the geometry itself where OSM's parts are incomplete (Gendarmenmarkt, Konzerthaus, museums), with its
//       generalised dome pyramids replaced by revolved domes fitted to the drum.
//  - Wikidata heights (P2048) as checks, and for a few documented elements OSM does not map (Victoria on the
//    Siegessäule, the Quadriga, the Fernsehturm's tapering shaft, the Funkturm's lattice, Oberbaumbrücke's arches).
//  - OpenFreeMap z14 building tiles: the ids of the base-map extrusions each model replaces.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import unzipper from 'unzipper';
import { ATOM_BASE, lonLatToUtm33, utm33ToLonLat, parseBuildings, newell, triangulate, type Bldg } from './build-buildings3d.ts';
import {
  MeshBuilder, cap, walls, radial, lathe, orientedRoof, skillion, PROFILES, centroid, cleanRing, orient, ringArea, roundOff,
  meanRadius, starShaped, convexHull, minAreaRect, parseDirection, type Earcut, type Ring, type Style, type V2, type V3,
} from './landmark-geom.ts';
import { encodeLandmarks, LM_MAT, pointInRing, type Landmark3dInfo, type Landmark3dMesh } from '../shared/landmarks3d.ts';

const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental)';
const OVERPASS = 'https://maps.mail.ru/osm/tools/overpass/api/interpreter';
const CACHE = 'data/landmarks3d/cache';
export const OUT_FILE = 'web/src/assets/landmarks3d.bin.gz';
const POS_SCALE = 32;
const D2R = Math.PI / 180;

// ---------------------------------------------------------------- colours and materials
const NAMED: Record<string, string> = {
  white: '#f2f0ea', black: '#222222', grey: '#8c8c8c', gray: '#8c8c8c', silver: '#b8bcc0', red: '#b8312f', brown: '#7b5a44',
  tan: '#d2b48c', beige: '#e6dcc3', gold: '#d9b23c', yellow: '#e2c64a', green: '#4f8a5b', blue: '#4b6fa8', lightgrey: '#c8c8c8',
  mediumaquamarine: '#66cdaa', darkgrey: '#5e5e5e', orange: '#d9822b', maroon: '#7a2e2e', sandybrown: '#d8a56d',
};
export function parseColour(v: string | undefined): [number, number, number] | null {
  if (!v) return null;
  let s = v.trim().toLowerCase();
  if (NAMED[s]) s = NAMED[s];
  if (/^[0-9a-f]{6}$/.test(s)) s = `#${s}`;
  const m = /^#([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const hex = (s: string) => parseColour(s)!;
const mix = (a: number[], b: number[], t: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as [number, number, number];
const VERDIGRIS = hex('#6fa48c');
const GOLD = hex('#d9b23c');
const isGoldish = (c: number[] | null) => !!c && c[0] > 200 && c[1] > 170 && c[2] < 110;

const WALL_MATERIAL: Record<string, [string, number]> = {
  brick: ['#a5583f', LM_MAT.brick], sandstone: ['#d8c69e', LM_MAT.masonry], stone: ['#cbbfa5', LM_MAT.masonry],
  concrete: ['#cdcac2', LM_MAT.concrete], glass: ['#7f9fb0', LM_MAT.glass], metal: ['#a9adb3', LM_MAT.steel], steel: ['#a9adb3', LM_MAT.steel],
  plaster: ['#e4dccb', LM_MAT.masonry],
};
const ROOF_MATERIAL: Record<string, [string, number]> = {
  copper: ['#6fa48c', LM_MAT.copper], glass: ['#9cc0cf', LM_MAT.glass], roof_tiles: ['#a5604a', LM_MAT.masonry], slate: ['#5b5e66', LM_MAT.masonry],
  metal: ['#7d8288', LM_MAT.steel], steel: ['#9aa0a6', LM_MAT.steel], tar_paper: ['#6e6b67', LM_MAT.masonry], stone: ['#b9ae98', LM_MAT.masonry],
  gold: ['#d9b23c', LM_MAT.gold], brick: ['#9a5440', LM_MAT.brick], grass: ['#6f8a55', LM_MAT.masonry], concrete: ['#b8b5ae', LM_MAT.concrete],
};

// ---------------------------------------------------------------- landmark definitions
type Tags = Record<string, string>;
interface Part { ref: string; rings: Ring[]; tags: Tags }
interface Ctx {
  mb: MeshBuilder; earcut: Earcut; toLocal: (lon: number, lat: number) => V2; parts: Part[]; outline: Ring[];
  lod2Top: (r: Ring) => { max: number; min: number } | null; log: (s: string) => void; def: Def; partStyle: (p: Part, roof: boolean) => Style;
}
interface Def {
  key: string; name: string; wikidata: string;
  /** OSM outline elements ('w123' / 'r456'); building:parts inside them are used. 'lod2:<gml id>' adds a LoD2
   *  building's ground footprint instead, for a wing that OSM maps as a separate, unnamed building */
  outline: string[];
  /** which OSM building:parts to render (default all) */
  parts?: 'all' | 'domes' | 'none';
  /** LoD2: none (default), fill (where no chosen OSM part is), or all */
  lod2?: 'none' | 'fill' | 'all';
  /** also take LoD2 buildings with at least this share of their ground vertices inside the outline (porticos split
   *  off as their own buildings) */
  lod2Overlap?: number;
  /** replace LoD2 roof pyramids above this height by revolved domes fitted to the drum */
  lod2Domes?: number;
  /** also render the outline element itself as a building (it carries the body; parts only the domes) */
  outlineBody?: boolean;
  /** render outline elements without parts as buildings (KWG: several buildings, a few with parts) */
  outlinesAsParts?: boolean;
  skipParts?: string[];
  skipIf?: (p: Part) => boolean;
  /** per-element style overrides (wall/roof material + colour) */
  style?: Record<string, { wall?: [string, number]; roof?: [string, number] }>;
  wall: string; roof?: string; wallMat?: number;
  /** raise OSM domes to the LoD2 top where LoD2 is higher (domes OSM maps too low) */
  lod2RaiseDomes?: boolean;
  /** make every dome-like roof gold */
  goldDomes?: boolean;
  /** glass roofs glow at night */
  glassMat?: number;
  /** clamp heights to (documented total height) */
  clampTop?: number;
  extra?: (c: Ctx) => void;
}

/** Revolved statue-like figure (no OSM/LoD2 data at this size), [z, radius] relative to its base. */
const FIGURE: [number, number][] = [[0, 1.5], [1.0, 1.35], [2.6, 0.95], [3.8, 0.75], [4.8, 0.95], [5.6, 0.7], [6.4, 0.45], [7.2, 0.55], [7.9, 0.35], [8.4, 0]];

/** A box between two points (a beam) of square section w. */
function beam(mb: MeshBuilder, a: V3, b: V3, w: number, s: Style) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  if (l < 1e-3) return;
  const t = [d[0] / l, d[1] / l, d[2] / l];
  const up = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let u = [t[1] * up[2] - t[2] * up[1], t[2] * up[0] - t[0] * up[2], t[0] * up[1] - t[1] * up[0]];
  const ul = Math.hypot(u[0], u[1], u[2]); u = u.map((x) => (x / ul) * (w / 2));
  const v = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]];
  const off = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([i, j]) => [u[0] * i + v[0] * j, u[1] * i + v[1] * j, u[2] * i + v[2] * j]);
  for (let k = 0; k < 4; k++) {
    const o0 = off[k], o1 = off[(k + 1) % 4];
    const P = (p: V3, o: number[]): V3 => [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
    const want: V3 = [o0[0] + o1[0], o0[1] + o1[1], o0[2] + o1[2]];
    mb.tri(P(a, o0), P(b, o0), P(b, o1), want, 0, s);
    mb.tri(P(a, o0), P(b, o1), P(a, o1), want, 0, s);
  }
}

/** An extruded box over a ring from z0 to z1 (walls + top). */
function prism(c: Ctx, ring: Ring, z0: number, z1: number, s: Style) {
  const r = orient(ring, true);
  walls(c.mb, [r], z0, () => z1, [], s);
  cap(c.mb, c.earcut, [r], () => z1, s);
}

const rect = (ctr: V2, a: V2, hu: number, hv: number): Ring => {
  const b: V2 = [-a[1], a[0]];
  return [[-hu, -hv], [hu, -hv], [hu, hv], [-hu, hv]].map(([u, v]) => [ctr[0] + a[0] * u + b[0] * v, ctr[1] + a[1] * u + b[1] * v] as V2);
};
const partById = (c: Ctx, ref: string) => c.parts.find((p) => p.ref === ref);

export const DEFS: Def[] = [
  { key: 'franzoesischer-dom', name: 'Französischer Dom', wikidata: 'Q315694', outline: ['w28248283', 'lod2:DEBE01YYK000000j'], parts: 'none', lod2: 'all', lod2Domes: 40, lod2Overlap: 0.1, wall: '#ddd0b2', roof: '#7f9a8d' },
  { key: 'deutscher-dom', name: 'Deutscher Dom', wikidata: 'Q315644', outline: ['w43347270', 'lod2:DEBE01YYK00004Lg'], parts: 'none', lod2: 'all', lod2Domes: 40, lod2Overlap: 0.1, wall: '#d3c5b4', roof: '#7f9a8d' },
  { key: 'konzerthaus', name: 'Konzerthaus', wikidata: 'Q702548', outline: ['w217512230'], parts: 'none', lod2: 'all', wall: '#e6dcc4', roof: '#7f9a8d' },
  {
    key: 'berliner-dom', name: 'Berliner Dom', wikidata: 'Q154563', outline: ['w313670734'], wall: '#d9d1b8', roof: '#8fb5a0',
    // OSM stops at the lantern (82 m); the lantern's crown and cross reach 98 m (Wikidata P2048)
    extra: (c) => {
      const l = c.parts.find((p) => p.tags.height === '82');
      if (!l) return c.log('Berliner Dom: lantern part not found');
      const ctr = centroid(l.rings[0]);
      lathe(c.mb, ctr, [[82, 1.6], [86, 1.3], [90, 0.9], [94, 0.6], [96, 0.35], [98, 0]], { rgb: GOLD, mat: LM_MAT.gold }, 16);
    },
  },
  { key: 'reichstag', name: 'Reichstagsgebäude', wikidata: 'Q151897', outline: ['r2201742'], wall: '#d2cdb7', roof: '#8a8c86', glassMat: LM_MAT.glassLit },
  {
    key: 'brandenburger-tor', name: 'Brandenburger Tor', wikidata: 'Q82425', outline: ['w518071791'], wall: '#d7c39b', roof: '#8a9a8a',
    // the Quadriga (copper, about 5 m tall on the attic, top at 26 m, Wikidata P2048): chariot block + Victoria
    extra: (c) => {
      const top = Math.max(...c.parts.map((p) => num(p.tags.height) ?? 0));
      const o = minAreaRect(c.outline[0]);
      const ctr = o.c;
      const cu: Style = { rgb: hex('#4f8f77'), mat: LM_MAT.copper };
      // four horses abreast + chariot, facing east (across the gate's long axis)
      prism(c, rect(ctr, o.a, 2.9, 3.4), top, top + 3.2, cu);
      lathe(c.mb, [ctr[0] - o.b[0] * 1.6, ctr[1] - o.b[1] * 1.6], FIGURE.map(([z, r]) => [top + 3.2 + z * 0.33, r * 0.6] as [number, number]), cu, 12);
    },
  },
  {
    key: 'fernsehturm', name: 'Berliner Fernsehturm', wikidata: 'Q151356', outline: ['w556435241'], wall: '#efe7dd', clampTop: 368,
    skipParts: ['w397891642'], // the shaft is mapped as a plain cylinder: replaced by its real taper below
    style: { w326772329: { wall: ['#d6dbe2', LM_MAT.steel], roof: ['#d6dbe2', LM_MAT.steel] }, w304987176: { wall: ['#c8302c', LM_MAT.beacon] } },
    // shaft: 32 m wide at the foot, ~9 m under the sphere (documented); OSM: sphere 205–235 m
    extra: (c) => {
      const sphere = partById(c, 'w326772329');
      const ctr = sphere ? centroid(sphere.rings[0]) : centroid(c.outline[0]);
      lathe(c.mb, ctr, [[0, 16.5], [8, 14], [30, 11.2], [80, 8.4], [150, 6.4], [198, 5.0], [205, 4.8], [205.01, 0]], { rgb: hex('#efe9e1'), mat: LM_MAT.concrete }, 40);
    },
  },
  { key: 'rotes-rathaus', name: 'Rotes Rathaus', wikidata: 'Q155210', outline: ['r4211905'], wall: '#b0624a', wallMat: LM_MAT.brick, roof: '#5f5d66' },
  {
    key: 'siegessaeule', name: 'Siegessäule', wikidata: 'Q154987', outline: ['w718035022'], wall: '#ddb692', roof: '#9fb9a0',
    // Victoria (gilded bronze, 8.3 m) stands on the 58.6 m capital; total 67 m (Wikidata P2048)
    extra: (c) => {
      const capital = partById(c, 'w103812715');
      const ctr = capital ? centroid(capital.rings[0]) : centroid(c.outline[0]);
      const g: Style = { rgb: GOLD, mat: LM_MAT.gold };
      lathe(c.mb, ctr, FIGURE.map(([z, r]) => [58.6 + z, r] as [number, number]), g, 16);
      // wings
      beam(c.mb, [ctr[0] - 2.2, ctr[1], 63.2], [ctr[0] + 2.2, ctr[1], 65.6], 0.35, g);
    },
  },
  {
    key: 'kaiser-wilhelm-gedaechtniskirche', name: 'Kaiser-Wilhelm-Gedächtniskirche', wikidata: 'Q153951',
    outline: ['w15218373', 'w15218371', 'w15218372', 'w15218374', 'w15218375', 'w70380143'], outlinesAsParts: true, wall: '#a99f8a', roof: '#6f9a86',
    // Eiermann's octagon and bell tower: walls of blue glass blocks, lit from inside at night
    style: { w15218371: { wall: ['#46557e', LM_MAT.glassBlue] }, w15218372: { wall: ['#46557e', LM_MAT.glassBlue] } },
  },
  { key: 'humboldt-forum', name: 'Humboldt Forum (Berliner Schloss)', wikidata: 'Q170119', outline: ['r3007958'], parts: 'domes', lod2: 'fill', wall: '#d6bf9f', roof: '#9a9c98',
    style: { w618992347: { roof: ['#5f8f7c', LM_MAT.copper] } }, // OSM's roof:colour is the dark undercoat; the dome is copper
  },
  {
    key: 'oberbaumbruecke', name: 'Oberbaumbrücke', wikidata: 'Q695082', outline: ['w288514442'], wall: '#9c4a36', wallMat: LM_MAT.brick, roof: '#8e4433',
    // the bridge body: seven brick arches over the Spree (deck at OSM's 6 m)
    extra: (c) => arcade(c, c.outline[0], 7, 6, { rgb: hex('#9c4a36'), mat: LM_MAT.brick }),
  },
  { key: 'marienkirche', name: 'St. Marienkirche', wikidata: 'Q679101', outline: ['w474111581'], wall: '#a9785c', wallMat: LM_MAT.brick, roof: '#6f9a86' },
  { key: 'nikolaikirche', name: 'Nikolaikirche', wikidata: 'Q679052', outline: ['w23813200'], wall: '#987c5d', wallMat: LM_MAT.brick, roof: '#81b79b' },
  { key: 'st-hedwig', name: 'St.-Hedwigs-Kathedrale', wikidata: 'Q252424', outline: ['w58608090'], wall: '#d9c5a4', roof: '#7bb3a0' },
  { key: 'neue-synagoge', name: 'Neue Synagoge', wikidata: 'Q246474', outline: ['w24054915'], outlineBody: true, goldDomes: true, wall: '#d4bd85', roof: '#8c9190' },
  { key: 'schloss-charlottenburg', name: 'Schloss Charlottenburg', wikidata: 'Q154996', outline: ['w186517395'], parts: 'none', lod2: 'all', wall: '#e8dcbc', roof: '#7c9a8a',
    // LoD2 has no cupola; OSM maps only its octagonal drum (w122401455, 13 m across, no heights). Approximate
    // cupola on that footprint: drum 10 m, copper dome, lantern and the gilded Fortuna (top ≈ 46 m, not verified)
    extra: (c) => {
      const d = partById(c, 'w122401455');
      if (!d) return c.log('Charlottenburg: drum part not found');
      const ring = orient(d.rings[0], true);
      const ctr = centroid(ring), R = meanRadius(ring, ctr);
      const base = c.lod2Top(ring)?.max ?? 19;
      const st = c.partStyle(d, false);
      prism(c, ring, base - 2, base + 10, { rgb: hex(c.def.wall), mat: st.mat });
      radial(c.mb, ring, ctr, base + 10, R * 1.05, PROFILES.dome, { rgb: VERDIGRIS, mat: LM_MAT.copper });
      lathe(c.mb, ctr, [[base + 10 + R * 1.05 - 0.5, 1.7], [base + 10 + R * 1.05 + 3.5, 1.5], [base + 10 + R * 1.05 + 3.51, 0]], { rgb: VERDIGRIS, mat: LM_MAT.copper }, 12);
      lathe(c.mb, ctr, FIGURE.map(([z, r]) => [base + 10 + R * 1.05 + 3.5 + z * 0.6, r * 0.5] as [number, number]), { rgb: GOLD, mat: LM_MAT.gold }, 12);
      c.log(`  cupola on the drum: base ${base.toFixed(1)} m, Ø ${(2 * R).toFixed(1)} m`);
    },
  },
  {
    key: 'funkturm', name: 'Funkturm', wikidata: 'Q699724', outline: ['w30926247'], wall: '#8d939a', wallMat: LM_MAT.steel, roof: '#8d939a',
    // OSM maps the lattice as a solid pyramid: replaced by the lattice itself
    skipIf: (p) => p.tags['roof:shape'] === 'pyramidal' && (num(p.tags.height) ?? 0) > 100,
    extra: (c) => {
      const pyr = c.parts.find((p) => p.tags['roof:shape'] === 'pyramidal' && (num(p.tags.height) ?? 0) > 100);
      lattice(c, pyr ? pyr.rings[0] : c.outline[0], 1, num(pyr?.tags.height) ?? 146.78);
    },
  },
  { key: 'bode-museum', name: 'Bode-Museum', wikidata: 'Q157825', outline: ['r4211594'], parts: 'domes', lod2: 'fill', lod2RaiseDomes: true, wall: '#ddcbb2', roof: '#7f9a8d' },
  { key: 'alte-nationalgalerie', name: 'Alte Nationalgalerie', wikidata: 'Q162111', outline: ['w313670733'], parts: 'none', lod2: 'all', wall: '#e2c6a9', roof: '#8fa596' },
  { key: 'altes-museum', name: 'Altes Museum', wikidata: 'Q156722', outline: ['r3619'], parts: 'none', lod2: 'all', wall: '#e4dccb', roof: '#a7a59c' },
];

const num = (v: string | undefined): number | null => {
  if (v == null) return null;
  const n = parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

/** The steel lattice of the Funkturm: four legs from the footprint's corners to the top, rings and X-bracing. */
function lattice(c: Ctx, ring: Ring, z0: number, z1: number) {
  const o = minAreaRect(ring);
  const s: Style = { rgb: hex('#8b9198'), mat: LM_MAT.steel };
  const half = (z: number) => { const t = (z - z0) / (z1 - z0); return o.hu * (1 - t) + 0.9 * t; };
  const corner = (z: number, i: number): V3 => {
    const h = half(z), sx = [1, -1, -1, 1][i], sy = [1, 1, -1, -1][i];
    return [o.c[0] + (o.a[0] * sx + o.b[0] * sy) * h, o.c[1] + (o.a[1] * sx + o.b[1] * sy) * h, z];
  };
  const levels: number[] = [];
  for (let z = z0; z < z1 - 1; z += z < 60 ? 9 : 11) levels.push(z);
  levels.push(z1);
  for (let k = 0; k + 1 < levels.length; k++) {
    const za = levels[k], zb = levels[k + 1];
    const w = 0.9 * (1 - (za - z0) / (z1 - z0)) + 0.25;
    for (let i = 0; i < 4; i++) {
      beam(c.mb, corner(za, i), corner(zb, i), w, s);
      beam(c.mb, corner(zb, i), corner(zb, (i + 1) % 4), w * 0.6, s);
      beam(c.mb, corner(za, i), corner(zb, (i + 1) % 4), w * 0.45, s);
      beam(c.mb, corner(za, (i + 1) % 4), corner(zb, i), w * 0.45, s);
    }
  }
}

/** A bridge body: an arched brick arcade along the outline's long axis, n spans, deck top at `deck` m. */
function arcade(c: Ctx, ring: Ring, n: number, deck: number, s: Style) {
  const o = minAreaRect(ring);
  // profile in (u, z): the deck with n semi-elliptic openings (springing 0.8 m, crown 1.6 m under the deck)
  const L = 2 * o.hu, pier = Math.min(5, L / (n * 4)), span = (L - pier * (n + 1)) / n;
  const prof: V2[] = [[-o.hu, 0]];
  for (let i = 0; i < n; i++) {
    const u0 = -o.hu + pier * (i + 1) + span * i, u1 = u0 + span;
    prof.push([u0, 0]);
    for (let k = 0; k <= 10; k++) { const a = Math.PI - (k / 10) * Math.PI; prof.push([(u0 + u1) / 2 + (Math.cos(a) * span) / 2, 0.8 + Math.sin(a) * (deck - 2.4)]); }
    prof.push([u1, 0]);
  }
  prof.push([o.hu, 0], [o.hu, deck], [-o.hu, deck]);
  const P = (q: V2, v: number): V3 => [o.c[0] + o.a[0] * q[0] + o.b[0] * v, o.c[1] + o.a[1] * q[0] + o.b[1] * v, q[1]];
  const flat = prof.flatMap((p) => p);
  const t = c.earcut(flat, [], 2);
  const cw = ringArea(prof) < 0;
  // two arched side walls (1.8 m thick) instead of a solid body: the map draws the road on the bridge at ground
  // level, so a deck slab (or the arch vaults seen from above) would cover it
  const W = Math.min(1.8, o.hv / 3);
  for (const [v0, v1] of [[-o.hv, -o.hv + W], [o.hv - W, o.hv]]) {
    for (const [v, side] of [[v0, -1], [v1, 1]] as const) {
      const want: V3 = [o.b[0] * side, o.b[1] * side, 0];
      for (let i = 0; i < t.length; i += 3) c.mb.tri(P(prof[t[i]], v), P(prof[t[i + 1]], v), P(prof[t[i + 2]], v), want, 0, s);
    }
    for (let i = 0; i < prof.length; i++) {
      const p = prof[i], q = prof[(i + 1) % prof.length];
      if (p[1] === 0 && q[1] === 0) continue; // on the water
      const du = q[0] - p[0], dz = q[1] - p[1];
      const nu = cw ? -dz : dz, nz = cw ? du : -du; // outward in (u, z)
      const want: V3 = [o.a[0] * nu, o.a[1] * nu, nz];
      c.mb.tri(P(p, v0), P(q, v0), P(q, v1), want, nz > 0.7 ? 1 : 0, s);
      c.mb.tri(P(p, v0), P(q, v1), P(p, v1), want, nz > 0.7 ? 1 : 0, s);
    }
  }
}

// ---------------------------------------------------------------- OSM
interface OsmEl { type: 'way' | 'relation' | 'node'; id: number; tags?: Tags; geometry?: { lat: number; lon: number }[]; members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[] }

function overpassQuery(): string {
  const refs = DEFS.flatMap((d) => d.outline).filter((r) => !r.startsWith('lod2:')).map((r) => `${r[0] === 'w' ? 'way' : 'relation'}(${r.slice(1)});`).join('');
  return `[out:json][timeout:180];(${refs})->.l;.l out geom;(way["building:part"](around.l:30);relation["building:part"](around.l:30););out geom;`;
}

async function loadOsm(refresh: boolean): Promise<OsmEl[]> {
  const file = path.join(CACHE, 'overpass.json');
  if (!refresh && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).elements;
  let r: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((res) => setTimeout(res, 30000 * attempt)); // busy mirror (429/504): back off
    r = await fetch(OVERPASS, { method: 'POST', headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(overpassQuery())}` });
    if (r.ok || (r.status !== 429 && r.status < 500)) break;
  }
  if (!r?.ok) throw new Error(`Overpass: HTTP ${r?.status}`);
  const txt = await r.text();
  fs.writeFileSync(file, txt);
  return JSON.parse(txt).elements;
}

/** Rings (lon/lat, open) of a way or multipolygon relation: [outers…, inners…] with roles. */
function elRings(e: OsmEl): { outer: [number, number][][]; inner: [number, number][][] } {
  const g = (geo: { lat: number; lon: number }[]) => geo.map((p) => [p.lon, p.lat] as [number, number]);
  if (e.type === 'way') return { outer: e.geometry ? [g(e.geometry)] : [], inner: [] };
  const join = (segs: [number, number][][]) => {
    const out: [number, number][][] = [];
    const rest = segs.map((s) => [...s]);
    while (rest.length) {
      let cur = rest.shift()!;
      for (let guard = 0; guard < 1000 && (cur[0][0] !== cur[cur.length - 1][0] || cur[0][1] !== cur[cur.length - 1][1]); guard++) {
        const last = cur[cur.length - 1];
        const i = rest.findIndex((s) => (s[0][0] === last[0] && s[0][1] === last[1]) || (s[s.length - 1][0] === last[0] && s[s.length - 1][1] === last[1]));
        if (i < 0) break;
        const s = rest.splice(i, 1)[0];
        cur = cur.concat((s[0][0] === last[0] && s[0][1] === last[1] ? s : [...s].reverse()).slice(1));
      }
      out.push(cur);
    }
    return out;
  };
  const m = (role: string) => (e.members ?? []).filter((x) => x.type === 'way' && x.role === role && x.geometry).map((x) => g(x.geometry!));
  return { outer: join(m('outer')), inner: join(m('inner')) };
}

// ---------------------------------------------------------------- LoD2
async function lod2Tile(id: string): Promise<Bldg[]> {
  const dir = path.join(CACHE, 'lod2');
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, `LoD2_${id}.zip`);
  if (!fs.existsSync(zip)) {
    const r = await fetch(`${ATOM_BASE}LoD2_${id}.zip`, { headers: { 'User-Agent': USER_AGENT } });
    if (!r.ok) throw new Error(`LoD2 ${id}: HTTP ${r.status}`);
    fs.writeFileSync(zip, Buffer.from(await r.arrayBuffer()));
  }
  const d = await unzipper.Open.file(zip);
  const entry = d.files.find((f) => /\.(xml|gml)$/i.test(f.path));
  if (!entry) throw new Error(`no CityGML in ${zip}`);
  return parseBuildings((await entry.buffer()).toString('utf8'));
}

// ---------------------------------------------------------------- OpenFreeMap ids to hide
async function ofmFeatures(bbox: [number, number, number, number]) {
  const { VectorTile } = await import('@mapbox/vector-tile' as string);
  const { PbfReader } = await import('pbf' as string);
  const tj = (await (await fetch('https://tiles.openfreemap.org/planet', { headers: { 'User-Agent': USER_AGENT } })).json()) as { tiles: string[] };
  const z = 14, n = 2 ** z;
  const tx = (lon: number) => Math.floor(((lon + 180) / 360) * n);
  const ty = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D2R) + 1 / Math.cos(lat * D2R)) / Math.PI) / 2) * n);
  const feats: { id: number; rings: [number, number][][] }[] = [];
  for (let x = tx(bbox[0]); x <= tx(bbox[2]); x++) {
    for (let y = ty(bbox[3]); y <= ty(bbox[1]); y++) {
      const url = tj.tiles[0].replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
      const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      const L = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer()))).layers.building;
      for (let i = 0; L && i < L.length; i++) {
        const f = L.feature(i);
        if (typeof f.id !== 'number') continue;
        const g = f.toGeoJSON(x, y, z).geometry as { type: string; coordinates: unknown };
        const polys = (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []) as [number, number][][][];
        feats.push({ id: f.id, rings: polys.map((p) => p[0]) });
      }
    }
  }
  return feats;
}

// ---------------------------------------------------------------- per-landmark build
const DOME_SHAPES = new Set(['dome', 'onion']);

function buildLandmark(def: Def, els: Map<string, OsmEl>, allParts: OsmEl[], lod2: Bldg[], earcut: Earcut, log: (s: string) => void) {
  // outline (lon/lat) and origin
  const outLL: [number, number][][] = [];
  const outlineEls: OsmEl[] = [];
  for (const ref of def.outline) {
    if (ref.startsWith('lod2:')) {
      const b = lod2.find((x) => x.id === ref.slice(5));
      const grounds = b?.polys.filter((p) => p.kind === 'ground') ?? [];
      if (!grounds.length) throw new Error(`${def.name}: outline ${ref} missing from the LoD2 tiles`);
      for (const g of grounds) {
        const ring: [number, number][] = [];
        for (let i = 0; i < g.rings[0].length; i += 3) ring.push(utm33ToLonLat(g.rings[0][i], g.rings[0][i + 1]) as [number, number]);
        outLL.push(ring);
      }
      continue;
    }
    const e = els.get(ref);
    if (!e) throw new Error(`${def.name}: outline ${ref} missing from the Overpass result`);
    outlineEls.push(e);
    const r = elRings(e);
    outLL.push(...r.outer);
  }
  const all = outLL.flat();
  const lon0 = all.reduce((a, p) => a + p[0], 0) / all.length, lat0 = all.reduce((a, p) => a + p[1], 0) / all.length;
  const kx = D2R * 6378137 * Math.cos(lat0 * D2R), ky = D2R * 6378137;
  const toLocal = (lon: number, lat: number): V2 => [(lon - lon0) * kx, (lat - lat0) * ky];
  const ringLocal = (r: [number, number][]) => cleanRing(r.map((p) => toLocal(p[0], p[1])));
  const outline = outLL.map(ringLocal).filter((r) => r.length >= 3).map((r) => orient(r, true));
  const inOutline = (p: V2) => outline.some((r) => pointInRing(r, p[0], p[1]));

  const partOf = (e: OsmEl): Part | null => {
    const r = elRings(e);
    const outer = r.outer.map(ringLocal).filter((x) => x.length >= 3);
    if (!outer.length) return null;
    // one part per outer ring (holes go with the first, which is fine for buildings with courtyards)
    return { ref: `${e.type[0]}${e.id}`, rings: [orient(outer[0], true), ...r.inner.map(ringLocal).filter((x) => x.length >= 3).map((x) => orient(x, false))], tags: e.tags ?? {} };
  };
  // OSM parts whose centre lies inside the outline
  let parts: Part[] = [];
  const outlineRefs = new Set(def.outline);
  for (const e of allParts) {
    const ref = `${e.type[0]}${e.id}`;
    if (outlineRefs.has(ref)) continue;
    const p = partOf(e);
    if (p && inOutline(centroid(p.rings[0]))) parts.push(p);
  }
  if (def.outlinesAsParts) {
    for (const e of outlineEls) {
      const p = partOf(e);
      if (p && !parts.some((q) => pointInRing(p.rings[0], ...centroid(q.rings[0])))) parts.push(p);
    }
  }
  const usedParts = def.parts === 'none' ? [] : parts.filter((p) => {
    if (def.skipParts?.includes(p.ref) || def.skipIf?.(p)) return false;
    if (def.parts === 'domes') return DOME_SHAPES.has(p.tags['roof:shape'] ?? '');
    return true;
  });

  // LoD2: buildings whose footprint centre is inside the outline; ground = their lowest ground vertex
  const sel = lod2.filter((b) => {
    const pts: V2[] = [];
    for (const p of b.polys) if (p.kind === 'ground') for (let i = 0; i < p.rings[0].length; i += 3) { const [lon, lat] = utm33ToLonLat(p.rings[0][i], p.rings[0][i + 1]); pts.push(toLocal(lon, lat)); }
    if (!pts.length || Math.hypot(pts[0][0], pts[0][1]) > 2000) return false;
    if (inOutline([pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length])) return true;
    return def.lod2Overlap !== undefined && pts.filter(inOutline).length / pts.length >= def.lod2Overlap;
  });
  let ground = Infinity;
  for (const b of sel) for (const p of b.polys) if (p.kind === 'ground') for (let i = 2; i < p.rings[0].length; i += 3) ground = Math.min(ground, p.rings[0][i]);
  // each building's own ground vertices are pulled down to the common ground (the map is flat), so a portico on a
  // raised plinth doesn't float; roofs keep their real heights
  const lpolys = sel.flatMap((b) => {
    let own = Infinity;
    for (const p of b.polys) if (p.kind === 'ground') for (let i = 2; i < p.rings[0].length; i += 3) own = Math.min(own, p.rings[0][i]);
    return b.polys.filter((p) => p.kind !== 'ground').map((p) => ({
      kind: p.kind, b: b.id,
      rings: p.rings.map((r) => { const o: number[] = []; for (let i = 0; i < r.length; i += 3) { const [lon, lat] = utm33ToLonLat(r[i], r[i + 1]); const [x, y] = toLocal(lon, lat); o.push(x, y, r[i + 2] <= own + 0.05 ? 0 : r[i + 2] - ground); } return o; }),
    }));
  });
  // roof triangles for height sampling
  const roofTris: number[][] = [];
  for (const p of lpolys) {
    if (p.kind !== 'roof') continue;
    const n = newell(p.rings[0]);
    if (Math.abs(n[2]) < 0.2) continue;
    const t = triangulate(earcut, p.rings, n);
    for (let i = 0; i < t.length; i += 9) roofTris.push(t.slice(i, i + 9));
  }
  const lodAt = (x: number, y: number): number | null => {
    let best: number | null = null;
    for (const t of roofTris) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = t;
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const z = l1 * az + l2 * bz + l3 * cz;
      if (best === null || z > best) best = z;
    }
    return best;
  };
  const lod2Top = (r: Ring) => {
    const c = centroid(r);
    const samples = [c, ...r.map((p) => [c[0] + (p[0] - c[0]) * 0.7, c[1] + (p[1] - c[1]) * 0.7] as V2)];
    const zs = samples.map((p) => lodAt(p[0], p[1])).filter((z): z is number => z !== null);
    return zs.length ? { max: Math.max(...zs), min: Math.min(...zs) } : null;
  };

  const mb = new MeshBuilder();
  const sources = new Set<string>();
  const defWall = (): Style => ({ rgb: hex(def.wall), mat: def.wallMat ?? LM_MAT.masonry });
  const partStyle = (p: Part, roof: boolean): Style => {
    const o = def.style?.[p.ref];
    const t = p.tags;
    if (!roof) {
      if (o?.wall) return { rgb: hex(o.wall[0]), mat: o.wall[1] };
      const c = parseColour(t['building:colour']);
      const m = WALL_MATERIAL[t['building:material'] ?? t['building:facade:material'] ?? ''];
      if (isGoldish(c)) return { rgb: GOLD, mat: LM_MAT.gold };
      return { rgb: c ?? (m ? hex(m[0]) : hex(def.wall)), mat: m?.[1] ?? def.wallMat ?? LM_MAT.masonry };
    }
    if (o?.roof) return { rgb: hex(o.roof[0]), mat: o.roof[1] };
    const shape = t['roof:shape'] ?? '';
    if (def.goldDomes && DOME_SHAPES.has(shape)) return { rgb: GOLD, mat: LM_MAT.gold };
    const c = parseColour(t['roof:colour']);
    const mname = t['roof:material'] ?? '';
    const m = ROOF_MATERIAL[mname];
    if (isGoldish(c) || mname === 'gold') return { rgb: GOLD, mat: LM_MAT.gold };
    if (mname === 'glass') return { rgb: c ? mix(c, hex('#9cc0cf'), 0.5) : hex('#9cc0cf'), mat: def.glassMat ?? LM_MAT.glass };
    if (mname === 'copper') return { rgb: c ? mix(c, VERDIGRIS, 0.5) : VERDIGRIS, mat: LM_MAT.copper };
    if (c) return { rgb: c, mat: m?.[1] ?? (c[1] > c[0] + 12 && c[1] > c[2] ? LM_MAT.copper : LM_MAT.masonry) };
    if (m) return { rgb: hex(m[0]), mat: m[1] };
    if (DOME_SHAPES.has(shape) || shape === 'cone' || shape === 'pyramidal') return { rgb: VERDIGRIS, mat: LM_MAT.copper };
    return { rgb: hex(def.roof ?? '#8a8c86'), mat: LM_MAT.masonry };
  };

  // ---- OSM parts
  const renderPart = (p: Part, force?: { height: number; min: number }) => {
    const t = p.tags;
    const shape = t['roof:shape'] ?? (t.roof === 'flat' ? 'flat' : '');
    const bshape = t['building:shape'] ?? '';
    let height = force?.height ?? num(t.height);
    let minH = force?.min ?? num(t.min_height) ?? (num(t['building:min_level']) !== null ? num(t['building:min_level'])! * 3.2 : 0);
    let roofH = num(t['roof:height']);
    const lt = lod2Top(p.rings[0]);
    if (height === null) {
      if (lt) { height = lt.max; if (roofH === null && shape && shape !== 'flat' && lt.max - lt.min > 0.5) roofH = lt.max - lt.min; log(`  ${p.ref}: height ${height.toFixed(1)} m from LoD2`); }
      else height = (num(t['building:levels']) ?? 3) * 3.4 + (num(t['roof:levels']) ?? 0) * 2.8;
    }
    if (def.clampTop && height > def.clampTop) { log(`  ${p.ref}: top ${height} clamped to ${def.clampTop} m`); height = def.clampTop; }
    if (height - minH < 0.05) return;
    const ring = p.rings[0];
    const c = centroid(ring);
    const wallS = partStyle(p, false), roofS = partStyle(p, true);
    sources.add('OSM building:part');
    if (bshape === 'sphere') {
      const rr = roundOff(ring, c);
      const R = meanRadius(rr, c);
      const zc = (minH + height) / 2;
      radial(mb, rr, c, zc - R, 2 * R, PROFILES.sphere, wallS);
      return;
    }
    const radialShape = DOME_SHAPES.has(shape) || shape === 'cone' || (shape === 'pyramidal' && p.rings.length === 1 && starShaped(ring, c));
    if (radialShape) {
      const rr = DOME_SHAPES.has(shape) || shape === 'cone' ? roundOff(ring, c) : ring;
      const R = meanRadius(rr, c);
      if (roofH === null) roofH = Math.min(height - minH, shape === 'onion' ? 1.5 * R : R);
      // LoD2 sees domes OSM maps too low (Bode-Museum, Gendarmenmarkt): raise them to the official top
      if (def.lod2RaiseDomes && DOME_SHAPES.has(shape) && lt && lt.max > height + 2) { log(`  ${p.ref}: dome top ${height} → ${lt.max.toFixed(1)} m (LoD2)`); roofH += lt.max - height; height = lt.max; }
      roofH = Math.min(roofH, height - minH);
      const eave = height - roofH;
      walls(mb, [orient(rr, true)], minH, () => eave, [], wallS);
      radial(mb, rr, c, eave, roofH, PROFILES[shape] ?? PROFILES.cone, roofS, shape === 'pyramidal' || (shape === 'cone' && rr.length < 10));
      if (minH > 0.5) cap(mb, earcut, [orient(rr, false)], () => minH, wallS, true);
      return;
    }
    const pitched = shape && shape !== 'flat' && shape !== 'many';
    if (pitched) {
      const o = minAreaRect(ring);
      if (roofH === null) roofH = Math.min(o.hv * 0.8, (height - minH) * 0.45);
      roofH = Math.min(roofH, height - minH);
      const eave = height - roofH;
      if (shape === 'skillion') {
        const dir = parseDirection(t['roof:direction']);
        const d = dir ?? (Math.atan2(o.b[0], o.b[1]) * 180) / Math.PI;
        skillion(mb, earcut, p.rings, minH, eave, roofH, d, wallS, roofS);
        if (minH > 0.5) cap(mb, earcut, p.rings, () => minH, wallS, true);
        return;
      }
      if (roofH > 0.05 && orientedRoof(mb, earcut, p.rings, minH, eave, roofH, shape === 'pyramidal' ? 'hipped' : shape, t['roof:orientation'] === 'across', wallS, roofS)) {
        if (minH > 0.5) cap(mb, earcut, p.rings, () => minH, wallS, true);
        return;
      }
    }
    // flat (and unknown shapes)
    walls(mb, p.rings, minH, () => height!, [], wallS);
    cap(mb, earcut, p.rings, () => height!, roofS);
    if (minH > 0.5) cap(mb, earcut, p.rings, () => minH, wallS, true);
  };

  for (const p of usedParts) renderPart(p);
  if (def.outlineBody) {
    for (const e of outlineEls) {
      const p = partOf(e);
      if (p) renderPart({ ...p, tags: { ...p.tags, 'roof:shape': 'flat' } });
    }
  }

  // ---- LoD2 geometry
  if (def.lod2 && def.lod2 !== 'none') {
    const near = (x: number, y: number) => usedParts.some((p) => {
      const r = p.rings[0];
      if (pointInRing(r, x, y)) return true;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [ax, ay] = r[j], [bx, by] = r[i];
        const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l2));
        if (Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) < 1.5) return true;
      }
      return false;
    });
    // dome clusters: steep roof faces above lod2Domes, per building
    const domes = new Map<string, number[]>();
    for (const p of lpolys) {
      const n = newell(p.rings[0]);
      const zs = p.rings[0].filter((_, i) => i % 3 === 2);
      if (def.lod2Domes !== undefined && p.kind === 'roof' && n[2] > 0.2 && n[2] < 0.9 && Math.min(...zs) >= def.lod2Domes) {
        (domes.get(p.b) ?? domes.set(p.b, []).get(p.b)!).push(...p.rings[0]);
        continue;
      }
      const cx = p.rings[0].filter((_, i) => i % 3 === 0), cy = p.rings[0].filter((_, i) => i % 3 === 1);
      const mx = cx.reduce((a, b) => a + b, 0) / cx.length, my = cy.reduce((a, b) => a + b, 0) / cy.length;
      if (def.lod2 === 'fill' && near(mx, my)) continue;
      if (Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]) === 0) continue;
      const wall = p.kind === 'wall' || Math.abs(n[2]) < 0.2;
      const st: Style = wall ? defWall() : { rgb: hex(n[2] > 0.985 ? (def.roof ?? '#8a8c86') : def.roof ?? '#8a8c86'), mat: n[2] > 0.985 ? LM_MAT.masonry : LM_MAT.copper };
      if (!wall && n[2] > 0.985) st.rgb = mix(hex(def.roof ?? '#8a8c86'), hex('#bdb8ae'), 0.5);
      const tri = triangulate(earcut, p.rings, n);
      for (let i = 0; i < tri.length; i += 9) mb.tri([tri[i], tri[i + 1], tri[i + 2]], [tri[i + 3], tri[i + 4], tri[i + 5]], [tri[i + 6], tri[i + 7], tri[i + 8]], n as V3, wall ? 0 : 1, st);
      sources.add('LoD2');
    }
    for (const [b, pts] of domes) {
      const xy: V2[] = [];
      let z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < pts.length; i += 3) { xy.push([pts[i], pts[i + 1]]); z0 = Math.min(z0, pts[i + 2]); z1 = Math.max(z1, pts[i + 2]); }
      const hull = convexHull(xy);
      const c = centroid(hull);
      const rr = roundOff(hull, c, 32);
      // the drum top may be a little lower at the hull's corners: start at the lowest roof vertex
      radial(mb, rr, c, z0, z1 - z0, PROFILES.dome, { rgb: VERDIGRIS, mat: LM_MAT.copper });
      log(`  LoD2 ${b}: dome ${z0.toFixed(1)}–${z1.toFixed(1)} m, Ø ${(2 * meanRadius(rr, c)).toFixed(1)} m (replaces ${pts.length / 3} roof vertices)`);
      sources.add('LoD2 drum + revolved dome');
    }
  }

  const ctx: Ctx = { mb, earcut, toLocal, parts, outline, lod2Top, log, def, partStyle };
  if (def.extra) { def.extra(ctx); sources.add('documented dimensions (procedural)'); }

  return {
    mb, origin: [lon0, lat0] as [number, number], outLL, sources: [...sources], lod2Ids: sel.map((b) => b.id),
    stats: { osmParts: usedParts.length, lod2Buildings: def.lod2 && def.lod2 !== 'none' ? sel.length : 0, lod2Top: sel.length ? Math.max(...sel.map((b) => b.height)) : null },
  };
}

// ---------------------------------------------------------------- main
async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const earcut: Earcut = (await import('earcut' as string)).default;
  const refresh = process.argv.includes('--refresh');
  const elements = await loadOsm(refresh);
  const els = new Map<string, OsmEl>();
  for (const e of elements) els.set(`${e.type[0]}${e.id}`, e);
  const partEls = elements.filter((e) => e.tags?.['building:part']);
  console.log(`OSM: ${elements.length} elements (${partEls.length} building:parts)`);

  // LoD2 tiles touching any outline
  const tileIds = new Set<string>();
  for (const d of DEFS) for (const ref of d.outline) {
    const e = els.get(ref);
    if (!e) continue;
    for (const r of elRings(e).outer) for (const [lon, lat] of r) { const [E, N] = lonLatToUtm33(lon, lat); tileIds.add(`${Math.floor(E / 1000)}_${Math.floor(N / 1000)}`); }
  }
  const lod2: Bldg[] = [];
  for (const id of [...tileIds].sort()) { process.stdout.write(`LoD2 ${id}… `); const b = await lod2Tile(id); lod2.push(...b.filter((x) => !/^53001_/.test(x.fn))); console.log(`${b.length} buildings`); }

  const infos: Landmark3dInfo[] = [];
  const meshes: Landmark3dMesh[] = [];
  const report: unknown[] = [];
  for (const def of DEFS) {
    const lines: string[] = [];
    const r = buildLandmark(def, els, partEls, lod2, earcut, (s) => lines.push(s));
    const mb = r.mb;
    const n = mb.pos.length / 3;
    const pos = new Int16Array(n * 4);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
      const q = Math.round(mb.pos[i * 3 + k] * POS_SCALE);
      if (q < -32767 || q > 32767) throw new Error(`${def.name}: vertex out of Int16 range`);
      pos[i * 4 + k] = q;
    }
    const top = mb.top;
    infos.push({
      key: def.key, name: def.name, wikidata: def.wikidata, origin: [+r.origin[0].toFixed(7), +r.origin[1].toFixed(7)], vertices: n, triangles: mb.triangles,
      top: +top.toFixed(1), lod2Ids: r.lod2Ids, outline: r.outLL.map((ring) => ring.map((p) => [+p[0].toFixed(6), +p[1].toFixed(6)] as [number, number])), osmHide: [], sources: r.sources,
    });
    meshes.push({ pos, nrm: Int8Array.from(mb.nrm), col: Uint8Array.from(mb.col), idx: Uint32Array.from(mb.idx) });
    report.push({ key: def.key, name: def.name, wikidata: def.wikidata, top: +top.toFixed(1), triangles: mb.triangles, ...r.stats, sources: r.sources, notes: lines });
    console.log(`${def.name}: ${mb.triangles} triangles, top ${top.toFixed(1)} m (LoD2 measuredHeight ${r.stats.lod2Top ?? '–'}), ${r.sources.join(' + ')}`);
    for (const l of lines) console.log(l);
  }

  // base-map (OpenFreeMap z14) features under each model: centre inside the outline and ≥ 60 % of the vertices
  // inside or within ~3 m of it
  const allLL = infos.flatMap((i) => i.outline.flat());
  const bbox: [number, number, number, number] = [Math.min(...allLL.map((p) => p[0])), Math.min(...allLL.map((p) => p[1])), Math.max(...allLL.map((p) => p[0])), Math.max(...allLL.map((p) => p[1]))];
  process.stdout.write('OpenFreeMap z14 buildings… ');
  let feats: Awaited<ReturnType<typeof ofmFeatures>> = [];
  const ofmCache = path.join(CACHE, 'ofm-z14.json');
  if (!refresh && fs.existsSync(ofmCache)) feats = JSON.parse(fs.readFileSync(ofmCache, 'utf8'));
  else {
    // only the tiles under landmarks (not the whole bbox)
    const seen = new Set<number>();
    for (const i of infos) {
      const pts = i.outline.flat();
      const b: [number, number, number, number] = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
      for (const f of await ofmFeatures(b)) if (!seen.has(f.id)) { seen.add(f.id); feats.push(f); }
    }
    fs.writeFileSync(ofmCache, JSON.stringify(feats));
  }
  void bbox;
  console.log(`${feats.length} features`);
  for (const info of infos) {
    const kx = D2R * 6378137 * Math.cos(info.origin[1] * D2R), ky = D2R * 6378137;
    const loc = (p: number[]): V2 => [(p[0] - info.origin[0]) * kx, (p[1] - info.origin[1]) * ky];
    const rings = info.outline.map((r) => r.map(loc));
    const near = (p: V2) => rings.some((r) => {
      if (pointInRing(r, p[0], p[1])) return true;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [ax, ay] = r[j], [bx, by] = r[i];
        const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / l2));
        if (Math.hypot(p[0] - ax - t * (bx - ax), p[1] - ay - t * (by - ay)) < 3) return true;
      }
      return false;
    });
    const hide = new Set<number>();
    for (const f of feats) {
      const pts = f.rings.flat().map(loc);
      if (!pts.length || Math.abs(pts[0][0]) > 2000 || Math.abs(pts[0][1]) > 2000) continue;
      const c = centroid(cleanRing(f.rings[0].map(loc)));
      if (!rings.some((r) => pointInRing(r, c[0], c[1]))) continue;
      if (pts.filter(near).length / pts.length >= 0.6) hide.add(f.id);
    }
    info.osmHide = [...hide].sort((a, b) => a - b);
  }

  const header = {
    version: 1, built: new Date().toISOString(), posScale: POS_SCALE,
    attribution: '© OpenStreetMap contributors (ODbL); 3D-Gebäudemodelle LoD2 © Geoportal Berlin (dl-de/zero-2.0); Wikidata (CC0)',
    landmarks: infos,
  };
  const gz = zlib.gzipSync(encodeLandmarks(header, meshes), { level: 9 });
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, gz);
  fs.writeFileSync('data/landmarks3d/report.json', JSON.stringify(report, null, 1));
  const tris = infos.reduce((a, i) => a + i.triangles, 0);
  console.log(`done: ${infos.length} landmarks, ${tris} triangles, ${infos.reduce((a, i) => a + i.osmHide.length, 0)} OSM features hidden → ${OUT_FILE} (${(gz.length / 1e6).toFixed(2)} MB)`);
}

if (process.argv[1]?.endsWith('build-landmarks3d.ts')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
