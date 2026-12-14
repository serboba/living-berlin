// Trees: ~960k street and park trees from Baumbestand Berlin (Geoportal Berlin, dl-de/zero-2-0), as low-poly 3D trees.
// Static data built by tools/build-trees.ts into /data/trees/ (index.json + gzip tiles of ~1.4 × 1.4 km, format in
// shared/trees.ts). Only tiles near the view are fetched, from zoom ~14. Each tree is an instanced trunk plus a
// round (broadleaf) or conical (conifer) crown, sized from its real height, crown diameter and trunk girth. Crown
// colours follow the real date: bare, see-through twig crowns in winter, fresh green in spring, autumn colours.
// Hover shows the species, a tap opens a card (species, botanical name, planting year, height).
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { themeFor } from '../../map/style.ts';
import { FONT, ON_TOP, clamp01, fmtInt } from './_city.ts';
import { TREE_GRID, TreeGroup, decodeTile, tileKey, treeAt, type TreeIndex, type TreeTile } from '../../../../shared/trees.ts';

const ID = 'trees';
const BASE = '/data/trees';
const MIN_Z = 13.8; // trees appear (fade in to 14.2)
const TRUNK_Z = 14.6; // trunks are sub-pixel below this
const MAX_CACHED = 64;
const MAX_PARALLEL = 4;
const GREEN = '#5fae6b';

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

// ---------- meshes (unit size, flat shading baked into vertex colours; material off = cheapest shader) ----------
const LIGHT = (() => { const v = [-0.45, -0.55, 0.7]; const l = Math.hypot(...v); return v.map((x) => x / l); })();
function meshFrom(tris: number[][]) {
  const pos: number[] = [], col: number[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const [a, b, c] = [tris[i], tris[i + 1], tris[i + 2]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    const g = 0.58 + 0.42 * Math.max(0, (n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / l);
    for (const p of [a, b, c]) { pos.push(...p); col.push(g, g, g); }
  }
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}
const ring = (k: number, n: number, r: number, z: number, rot = 0) => {
  const a = ((k % n) / n) * Math.PI * 2 + rot;
  return [Math.cos(a) * r, Math.sin(a) * r, z];
};
/** Trunk: 5-sided prism, radius 1, z 0..1, no caps. */
const TRUNK_MESH = (() => {
  const t: number[][] = [], n = 5;
  for (let k = 0; k < n; k++) {
    const a0 = ring(k, n, 1, 0), a1 = ring(k + 1, n, 1, 0), b0 = ring(k, n, 0.8, 1), b1 = ring(k + 1, n, 0.8, 1);
    t.push(a0, a1, b1, a0, b1, b0);
  }
  return meshFrom(t);
})();
/** Broadleaf crown: a lumpy low-poly ellipsoid, diameter 1, z 0..1 (7 segments: 56 triangles; far LOD 5: 20). */
function roundMesh(n: number, bands: number[][]) {
  const t: number[][] = [];
  for (let b = 0; b < bands.length - 1; b++) {
    const [r0, z0] = bands[b], [r1, z1] = bands[b + 1];
    for (let k = 0; k < n; k++) {
      const rot0 = (b % 2) * (Math.PI / n), rot1 = ((b + 1) % 2) * (Math.PI / n);
      const p00 = ring(k, n, r0, z0, rot0), p01 = ring(k + 1, n, r0, z0, rot0);
      const p10 = ring(k, n, r1, z1, rot1), p11 = ring(k + 1, n, r1, z1, rot1);
      if (r0 > 0) t.push(p00, p01, p11);
      if (r1 > 0) t.push(p00, p11, p10);
    }
  }
  return meshFrom(t);
}
const ROUND_MESH = roundMesh(7, [[0, 0], [0.3, 0.12], [0.5, 0.42], [0.46, 0.7], [0.27, 0.92], [0, 1]]);
const ROUND_LO = roundMesh(5, [[0, 0], [0.44, 0.28], [0.44, 0.72], [0, 1]]);
/** Conifer crown: stacked 7-sided cones (tiers), diameter 1, z 0..1 (28 triangles; far LOD: one 5-sided cone, 10). */
function coneMesh(n: number, tiers: [number, number, number][]) {
  const t: number[][] = [];
  tiers.forEach(([r, z0, z1], i) => {
    const apex = [0, 0, z1], c = [0, 0, z0], rot = (i % 2) * (Math.PI / n);
    for (let k = 0; k < n; k++) {
      const p0 = ring(k, n, r, z0, rot), p1 = ring(k + 1, n, r, z0, rot);
      t.push(p0, p1, apex, p1, p0, c);
    }
  });
  return meshFrom(t);
}
const CONE_MESH = coneMesh(7, [[0.5, 0, 0.72], [0.36, 0.42, 1]]);
const CONE_LO = coneMesh(5, [[0.5, 0, 1]]);
const LOD_Z = 15.6; // simpler crowns below this zoom (they are a few pixels wide)

// ---------- season ----------
/** Colour + opacity of each crown group on a day of the year (interpolated between key days). */
const SEASON: Record<'leaf' | 'larch', [number, RGBA][]> = {
  // broadleaf: bare twigs (see-through brown-grey) → bud green → summer → autumn → bare
  leaf: [[0, [150, 132, 116, 92]], [95, [150, 132, 116, 96]], [112, [150, 192, 92, 235]], [135, [96, 150, 70, 255]],
    [245, [80, 128, 62, 255]], [275, [150, 148, 60, 255]], [295, [206, 136, 50, 245]], [315, [168, 104, 62, 190]],
    [330, [150, 132, 116, 96]], [366, [150, 132, 116, 92]]],
  // larch, dawn redwood: needles yellow then drop
  larch: [[0, [140, 108, 80, 140]], [100, [140, 108, 80, 145]], [120, [150, 196, 108, 245]], [270, [104, 146, 78, 255]],
    [295, [214, 160, 58, 250]], [320, [170, 120, 74, 170]], [366, [140, 108, 80, 140]]],
};
const CONIFER: RGBA = [42, 86, 60, 255];
const EVERGREEN: RGBA = [52, 98, 58, 255];
const TRUNK: RGB = [96, 76, 62];

function seasonColor(key: keyof typeof SEASON, day: number): RGBA {
  const k = SEASON[key];
  for (let i = 1; i < k.length; i++) {
    if (day <= k[i][0]) {
      const [d0, c0] = k[i - 1], [d1, c1] = k[i];
      const f = (day - d0) / Math.max(1, d1 - d0);
      return c0.map((v, j) => Math.round(v + (c1[j] - v) * f)) as RGBA;
    }
  }
  return k[k.length - 1][1];
}
function berlinDayOfYear(now: Date): number {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => +(p.find((x) => x.type === t)?.value ?? 0);
  return (Date.UTC(get('year'), get('month') - 1, get('day')) - Date.UTC(get('year'), 0, 1)) / 86_400_000;
}
const seasonName = (day: number) => (day < 80 || day >= 330 ? 'winter: broadleaf trees are bare' : day < 135 ? 'spring' : day < 266 ? 'summer' : 'autumn colours');

// ---------- per-tile instance buffers ----------
interface Part {
  /** instance → tree index in the tile */
  idx: Uint32Array;
  n: number;
  pos: Float32Array; // lon, lat, z
  mat: Float32Array; // instanceModelMatrix: 3×3 scale (column-major) + translation
  base: Uint8Array; // day colours (RGBA)
  /** binary data objects by light bucket; the same object is returned while unchanged (no GPU re-upload) */
  data: Map<number, object>;
}
interface Tile { key: string; t: TreeTile; trunks: Part; round: Part; cone: Part; lru: number }

const hash = (i: number, s: number) => { let h = (i * 374761393 + s * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** Real or estimated size of tree i: total height, crown diameter, trunk radius (m). */
function dims(t: TreeTile, i: number, group: TreeGroup): [number, number, number] {
  const girth = t.trunk[i] * 4; // cm
  let h = t.height[i] / 2;
  if (!(h >= 1.5)) h = girth ? Math.min(26, Math.max(4, 4 + girth * 0.075)) : group === TreeGroup.Conifer ? 11 : 9;
  let d = t.crown[i] / 2;
  const conical = group === TreeGroup.Conifer || group === TreeGroup.DeciduousConifer;
  if (!(d >= 1)) d = conical ? Math.min(9, Math.max(2, h * 0.38)) : Math.min(18, Math.max(2.5, h * 0.55));
  const r = Math.max(0.11, Math.min(1, girth ? girth / (2 * Math.PI) / 100 : h * 0.016));
  return [h, d, r];
}

function buildTile(key: string, t: TreeTile, species: TreeIndex['species'], day: number): Tile {
  const n = t.count;
  const groupOf = (i: number) => (species[t.species[i]]?.[3] ?? TreeGroup.Unknown) as TreeGroup;
  const roundIdx: number[] = [], coneIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    const g = groupOf(i);
    (g === TreeGroup.Conifer || g === TreeGroup.DeciduousConifer ? coneIdx : roundIdx).push(i);
  }
  const leaf = seasonColor('leaf', day), larch = seasonColor('larch', day);
  const alloc = (idx: number[]): Part => ({
    idx: Uint32Array.from(idx), n: idx.length, pos: new Float32Array(idx.length * 3), mat: new Float32Array(idx.length * 12),
    base: new Uint8Array(idx.length * 4), data: new Map(),
  });
  const all = Array.from({ length: n }, (_, i) => i);
  const trunks = alloc(all), round = alloc(roundIdx), cone = alloc(coneIdx);
  const lonOf = (i: number) => t.lon0 + (t.x[i] / 65535) * TREE_GRID.dlon;
  const latOf = (i: number) => t.lat0 + (t.y[i] / 65535) * TREE_GRID.dlat;
  const trunkTop = new Float32Array(n);
  const fill = (p: Part, conical: boolean) => {
    for (let k = 0; k < p.n; k++) {
      const i = p.idx[k], g = groupOf(i);
      const [h, d] = dims(t, i, g);
      const base = conical ? h * 0.1 : Math.max(1.8, h * 0.3);
      const ch = h - base;
      const bare = (g === TreeGroup.Deciduous || g === TreeGroup.Unknown) ? leaf[3] < 200 : g === TreeGroup.DeciduousConifer ? larch[3] < 200 : false;
      // bare crowns: the trunk shows up into the crown like a main branch
      trunkTop[i] = base + ch * (bare ? 0.55 : conical ? 0.25 : 0.3);
      p.pos[k * 3] = lonOf(i); p.pos[k * 3 + 1] = latOf(i); p.pos[k * 3 + 2] = base;
      // a little variety in width
      const w = d * (0.92 + 0.16 * hash(i, 1));
      p.mat[k * 12] = w; p.mat[k * 12 + 4] = w * (0.9 + 0.2 * hash(i, 2)); p.mat[k * 12 + 8] = ch;
      const c = g === TreeGroup.Conifer ? CONIFER : g === TreeGroup.Evergreen ? EVERGREEN : g === TreeGroup.DeciduousConifer ? larch : leaf;
      // per-species tint and per-tree jitter, so a street of lindens reads as one kind
      const sj = 0.9 + 0.2 * hash(t.species[i], 7), tj = 0.93 + 0.14 * hash(i, 3);
      for (let j = 0; j < 3; j++) p.base[k * 4 + j] = Math.min(255, c[j] * sj * tj);
      p.base[k * 4 + 3] = c[3];
    }
  };
  fill(round, false);
  fill(cone, true);
  for (let i = 0; i < n; i++) {
    const [, , r] = dims(t, i, groupOf(i));
    trunks.pos[i * 3] = lonOf(i); trunks.pos[i * 3 + 1] = latOf(i); trunks.pos[i * 3 + 2] = 0;
    trunks.mat[i * 12] = r; trunks.mat[i * 12 + 4] = r; trunks.mat[i * 12 + 8] = trunkTop[i];
    const tj = 0.85 + 0.3 * hash(i, 5);
    for (let j = 0; j < 3; j++) trunks.base[i * 4 + j] = TRUNK[j] * tj;
    trunks.base[i * 4 + 3] = 255;
  }
  return { key, t, trunks, round, cone, lru: 0 };
}

/** Binary data object for a part at a light level (0..10: night..day); cached per level. */
function partData(p: Part, light: number): object {
  let d = p.data.get(light);
  if (!d) {
    const k = 0.45 + 0.055 * light; // night: dark silhouettes; day: full colour
    const col = new Uint8Array(p.base.length);
    for (let i = 0; i < p.base.length; i += 4) {
      col[i] = p.base[i] * k; col[i + 1] = p.base[i + 1] * k; col[i + 2] = p.base[i + 2] * k; col[i + 3] = p.base[i + 3];
    }
    d = { length: p.n, attributes: {
      getPosition: { value: p.pos, size: 3 },
      instanceModelMatrix: { value: p.mat, size: 12 },
      getColor: { value: col, size: 4, normalized: true },
    } };
    p.data.clear(); // only one level is in use at a time
    p.data.set(light, d);
  }
  return d;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  let b = new Uint8Array(await r.arrayBuffer());
  // gzip unless the host already decoded it (Content-Encoding)
  if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return b;
}

const fmtM = (m: number) => (m >= 10 ? `${Math.round(m)} m` : `${m.toFixed(1).replace(/\.0$/, '')} m`);

export default function createTreesLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let index: TreeIndex | null = null;
  let indexError: string | null = null;
  let loadedAt: number | null = null;
  const tiles = new Map<string, Tile>();
  const pending = new Set<string>();
  const failed = new Map<string, number>(); // key → retry after (ms epoch)
  let wanted: string[] = [];
  let wantedAt = 0;
  let wantedView = '';
  let clock = 0;
  let shownTrees = 0;
  const buildMs: number[] = []; // decode + instance buffers per tile, for the debug hook
  let hovered: { key: string; i: number } | null = null;
  let selected: { key: string; i: number } | null = null;
  const day = berlinDayOfYear(new Date());

  async function loadIndex() {
    try {
      const r = await fetch(`${BASE}/index.json`, { cache: 'no-cache' });
      // a missing file comes back as the SPA's index.html on Cloudflare: check that it is JSON
      if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) throw new Error(`HTTP ${r.status}`);
      index = (await r.json()) as TreeIndex;
      loadedAt = Date.parse(index.generated) || Date.now();
      indexError = null;
    } catch (e) {
      indexError = `tree data not built (npm run build-trees): ${e}`;
      console.warn('[trees]', indexError);
    }
  }

  async function loadTile(key: string) {
    if (!index) return;
    pending.add(key);
    try {
      const bytes = await fetchBytes(`${BASE}/${key}.bin.gz?v=${encodeURIComponent(index.generated)}`);
      const t0 = performance.now();
      const t = decodeTile(bytes);
      tiles.set(key, buildTile(key, t, index.species, day));
      buildMs.push(+(performance.now() - t0).toFixed(1));
      if (buildMs.length > 50) buildMs.shift();
      failed.delete(key);
      evict();
    } catch (e) {
      console.warn('[trees] tile', key, e);
      failed.set(key, Date.now() + 30_000);
    } finally {
      pending.delete(key);
      pump();
    }
  }

  function pump() {
    for (const k of wanted) {
      if (pending.size >= MAX_PARALLEL) break;
      if (tiles.has(k) || pending.has(k) || (failed.get(k) ?? 0) > Date.now()) continue;
      void loadTile(k);
    }
  }

  function evict() {
    if (tiles.size <= MAX_CACHED) return;
    const keep = new Set(wanted);
    const old = [...tiles.values()].filter((t) => !keep.has(t.key)).sort((a, b) => a.lru - b.lru);
    for (const t of old.slice(0, tiles.size - MAX_CACHED)) tiles.delete(t.key);
  }

  /** Tiles to show: those in view and near the centre, nearest first (fewer when zoomed out). */
  function updateWanted(now: number) {
    if (!map || !index) return;
    const z = map.getZoom();
    const c = map.getCenter();
    const view = `${c.lng.toFixed(4)}|${c.lat.toFixed(4)}|${z.toFixed(2)}|${map.getBearing().toFixed(0)}|${map.getPitch().toFixed(0)}`;
    if (view === wantedView && now - wantedAt < 1000) return;
    wantedView = view; wantedAt = now;
    if (z < MIN_Z) { wanted = []; return; }
    // radius around the centre in metres: ~3 km at z14, ~1.4 km at z16
    const radius = 3000 * Math.pow(0.68, Math.max(0, z - 14));
    const b = map.getBounds();
    const KX = 111_320 * Math.cos((c.lat * Math.PI) / 180), KY = 110_574;
    const west = Math.max(b.getWest(), c.lng - radius / KX), east = Math.min(b.getEast(), c.lng + radius / KX);
    const south = Math.max(b.getSouth(), c.lat - radius / KY), north = Math.min(b.getNorth(), c.lat + radius / KY);
    const g = TREE_GRID;
    const x0 = Math.max(0, Math.floor((west - g.lon0) / g.dlon)), x1 = Math.min(g.nx - 1, Math.floor((east - g.lon0) / g.dlon));
    const y0 = Math.max(0, Math.floor((south - g.lat0) / g.dlat)), y1 = Math.min(g.ny - 1, Math.floor((north - g.lat0) / g.dlat));
    const list: [string, number][] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = tileKey(x, y);
      if (!index.tiles[k]) continue;
      const cx = g.lon0 + (x + 0.5) * g.dlon, cy = g.lat0 + (y + 0.5) * g.dlat;
      list.push([k, Math.hypot((cx - c.lng) * KX, (cy - c.lat) * KY)]);
    }
    list.sort((a, b2) => a[1] - b2[1]);
    wanted = list.slice(0, 20).map(([k]) => k);
    for (const k of wanted) { const t = tiles.get(k); if (t) t.lru = ++clock; }
    pump();
  }

  const tileOfLayer = (id: string | undefined) => {
    const m = /^trees-(round|cone|trunk)-(\d+_\d+)$/.exec(id ?? '');
    return m ? { part: m[1] as 'round' | 'cone' | 'trunk', key: m[2] } : null;
  };
  function pickToTree(info: PickingInfo): { key: string; i: number } | null {
    const p = tileOfLayer(info.layer?.id);
    if (!p || info.index < 0) return null;
    const tile = tiles.get(p.key);
    if (!tile) return null;
    const part = p.part === 'round' ? tile.round : p.part === 'cone' ? tile.cone : tile.trunks;
    const i = part.idx[info.index];
    return i === undefined ? null : { key: p.key, i };
  }
  const onHover = (info: PickingInfo) => { hovered = pickToTree(info); };
  // debug hook: window.__trees.state()
  (globalThis as { __trees?: unknown }).__trees = { state: () => ({ wanted, loaded: [...tiles.keys()], pending: [...pending], failed: [...failed.keys()], shownTrees, buildMs }) };

  const ctrl: LayerController = {
    id: ID,
    label: 'Trees',
    color: GREEN,
    group: 'Nature',
    visible: true,
    start(m) { map = m; void loadIndex(); },
    setVisible(v) { ctrl.visible = v; },

    deckLayers(nowMs): Layer[] {
      if (!map || !index) return [];
      updateWanted(nowMs);
      const z = map.getZoom();
      if (z < MIN_Z) { shownTrees = 0; return []; }
      const fade = clamp01((z - MIN_Z) / 0.4);
      const light = Math.round(10 * themeFor(new Date(nowMs)).daylight);
      const out: Layer[] = [];
      const leafAlpha = seasonColor('leaf', day)[3];
      // see-through bare crowns: blended, no depth writes (so they don't hide each other or the trunks)
      const bareParams = leafAlpha < 250 ? { depthWriteEnabled: false, blend: true, blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one-minus-src-alpha', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one-minus-src-alpha' } : {};
      let count = 0;
      const shown = wanted.map((k) => tiles.get(k)).filter((t): t is Tile => !!t);
      // trunks first, so translucent crowns blend over them
      if (z >= TRUNK_Z) for (const t of shown) {
        out.push(new SimpleMeshLayer({
          id: `trees-trunk-${t.key}`, mesh: TRUNK_MESH as any, data: partData(t.trunks, light) as any,
          material: false, opacity: fade, pickable: true, onHover,
        }));
      }
      for (const t of shown) {
        count += t.t.count;
        if (t.cone.n) out.push(new SimpleMeshLayer({
          id: `trees-cone-${t.key}`, mesh: (z < LOD_Z ? CONE_LO : CONE_MESH) as any, data: partData(t.cone, light) as any,
          material: false, opacity: fade, pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 90], onHover,
        }));
      }
      for (const t of shown) {
        if (t.round.n) out.push(new SimpleMeshLayer({
          id: `trees-round-${t.key}`, mesh: (z < LOD_Z ? ROUND_LO : ROUND_MESH) as any, data: partData(t.round, light) as any,
          material: false, opacity: fade, pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 90], onHover,
          parameters: bareParams as any,
        }));
      }
      shownTrees = count;
      // selected tree: a ring on the ground; hovered tree: its species
      const ringFor = (s: { key: string; i: number } | null) => {
        const tile = s && tiles.get(s.key);
        return tile ? treeAt(tile.t, s!.i) : null;
      };
      const sel = ringFor(selected);
      if (sel) {
        out.push(new ScatterplotLayer({
          id: 'trees-selected', data: [sel], getPosition: (d: typeof sel) => [d.lon, d.lat, 0.4],
          getRadius: Math.max(3, (sel.crown || 6) * 0.6), radiusUnits: 'meters', radiusMinPixels: 8,
          stroked: true, filled: false, getLineColor: [255, 255, 255, 230], lineWidthMinPixels: 2, parameters: ON_TOP as any,
        }));
      }
      const hov = ringFor(hovered);
      if (hov && index) {
        const sp = index.species[hov.species];
        const name = sp?.[0] || sp?.[1] || 'Tree';
        const h = hov.height || dims(tiles.get(hovered!.key)!.t, hovered!.i, sp?.[3] ?? TreeGroup.Unknown)[0];
        out.push(new TextLayer({
          id: 'trees-hover', data: [hov],
          getPosition: (d: typeof hov) => [d.lon, d.lat, h + 1], getText: () => name, getPixelOffset: [0, -6],
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          getSize: 12.5, sizeUnits: 'pixels', fontFamily: FONT, fontWeight: 650, characterSet: 'auto',
          getColor: [255, 255, 255, 255], background: true, getBackgroundColor: [14, 30, 20, 215],
          backgroundPadding: [6, 3, 6, 3], backgroundBorderRadius: 6,
          updateTriggers: { getText: name }, parameters: ON_TOP as any,
        } as any));
      }
      return out;
    },

    meta(): LayerMeta {
      if (!index) return { updated: null, stale: !!indexError, error: indexError, summary: indexError ? 'Tree data not available' : 'Loading tree index…' };
      const zoomedOut = !map || map.getZoom() < MIN_Z;
      return {
        updated: loadedAt, stale: false, error: null,
        summary: zoomedOut ? `${fmtInt(index.total)} trees · zoom in to see them` : `${fmtInt(shownTrees)} trees in view · ${seasonName(day)}`,
        stats: { Trees: index.total },
        legend: [
          { color: '#7a6a5c', label: day < 95 || day >= 325 ? 'Broadleaf (bare in winter)' : 'Broadleaf' },
          { color: '#2a563c', label: 'Conifer' },
        ],
      };
    },

    select(info: PickingInfo): Selection | null {
      const hit = pickToTree(info);
      if (!hit || !index) return null;
      const tile = tiles.get(hit.key)!;
      const r = treeAt(tile.t, hit.i);
      const sp = index.species[r.species] ?? ['', '', '', TreeGroup.Unknown];
      const [de, bot, genus, group] = sp;
      const fields: [string, string][] = [];
      if (de) fields.push(['Species', de]);
      if (bot) fields.push(['Botanical name', bot]);
      if (genus && !bot.startsWith(genus)) fields.push(['Genus', genus]);
      const nowYear = new Date().getFullYear();
      if (r.year) fields.push(['Planted', `${r.year}${r.year <= nowYear ? ` (${nowYear - r.year} years ago)` : ''}`]);
      fields.push(['Height', r.height ? fmtM(r.height) : 'not recorded']);
      if (r.crown) fields.push(['Crown diameter', fmtM(r.crown)]);
      if (r.trunk) fields.push(['Trunk girth', `${r.trunk} cm`]);
      fields.push(['Type', r.street ? 'Street tree' : 'Park / green-space tree']);
      fields.push(['Source', 'Baumbestand Berlin, Geoportal Berlin (dl-de/zero-2-0)']);
      const kind = group === TreeGroup.Conifer ? 'Conifer' : group === TreeGroup.DeciduousConifer ? 'Deciduous conifer' : group === TreeGroup.Evergreen ? 'Evergreen' : 'Broadleaf';
      return {
        kind: 'other',
        key: `tree:${hit.key}:${hit.i}`,
        title: de || bot || 'Tree',
        subtitle: [bot && de ? bot : kind, r.street ? 'street tree' : 'park tree'].join(' · '),
        color: GREEN,
        fields,
        position: () => [r.lon, r.lat],
      };
    },
    setSelected(k) {
      const m = /^tree:(\d+_\d+):(\d+)$/.exec(k ?? '');
      selected = m ? { key: m[1], i: +m[2] } : null;
    },
  };
  return ctrl;
}
