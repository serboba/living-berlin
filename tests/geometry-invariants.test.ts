// Geometry invariants: things that stand on the ground must touch it, at every level of detail and zoom.
// Fast (no browser). The browser suite (tests/e2e/) checks the same on the live layers, after real camera moves.
//
// Caught before: tree crowns drawn without their trunks for all but the 4 nearest tiles (crowns start ~30 % up the
// tree, so far trees hung in the air), and MapLibre rendering at a budgeted pixel ratio while deck drew at the
// device's (ef98810).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TREE_GRID, TreeGroup, encodeTile, tileOrigin, type TreeIndex, type TreeRecord } from '../shared/trees.ts';
import { decodeLandmarks } from '../shared/landmarks3d.ts';
import { decodeFar } from '../shared/far-buildings.ts';
import { decodeTile as decodeB3dTile, type B3dIndex } from '../web/src/layers/feeds/buildings3d.ts';
import { SLAB, SLAB_MURAL, ROW, ROW_MURAL, TOWER, SLAB_H, TOWER_H } from '../web/src/layers/feeds/_wall-slab.ts';
import { TREE_MESH, TREE_LO, TIERS, STAR_MESH, STAR_Z } from '../web/src/layers/feeds/_xmas-tree.ts';
import { decodeTile as decodeCityTile, decodeHeight } from '../engine/web/src/engine/codec.ts';

type MeshLike = { positions: { value: Float32Array } };
const zRange = (m: MeshLike): [number, number] => {
  const v = m.positions.value;
  let lo = Infinity, hi = -Infinity;
  for (let i = 2; i < v.length; i += 3) { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]); }
  return [lo, hi];
};

// ------------------------------------------------------------------------------------------------ classic: trees
/** A fake MapLibre map: only what the trees layer reads. */
function fakeMap(view: { lon: number; lat: number; zoom: number; bearing?: number; pitch?: number }) {
  const span = 0.6 * Math.pow(2, 14 - view.zoom); // wide enough that the tile choice is limited by the layer's radius
  return {
    view,
    getZoom: () => view.zoom,
    getCenter: () => ({ lng: view.lon, lat: view.lat }),
    getBearing: () => view.bearing ?? 0,
    getPitch: () => view.pitch ?? 60,
    getBounds: () => ({ getWest: () => view.lon - span, getEast: () => view.lon + span, getSouth: () => view.lat - span / 1.6, getNorth: () => view.lat + span / 1.6 }),
  };
}

/** Synthetic tree tiles around Mitte: every species group, known and unknown heights, crowns and girths. */
function treeFixture() {
  const species: TreeIndex['species'] = [
    ['Linde', 'Tilia cordata', 'Tilia', TreeGroup.Deciduous],
    ['Kiefer', 'Pinus sylvestris', 'Pinus', TreeGroup.Conifer],
    ['Lärche', 'Larix decidua', 'Larix', TreeGroup.DeciduousConifer],
    ['Stechpalme', 'Ilex aquifolium', 'Ilex', TreeGroup.Evergreen],
    ['', '', '', TreeGroup.Unknown],
  ];
  const tiles = new Map<string, Uint8Array>();
  const counts: Record<string, number> = {};
  const cx = Math.floor((13.405 - TREE_GRID.lon0) / TREE_GRID.dlon), cy = Math.floor((52.52 - TREE_GRID.lat0) / TREE_GRID.dlat);
  for (let x = cx - 3; x <= cx + 3; x++) for (let y = cy - 3; y <= cy + 3; y++) {
    const [lon0, lat0] = tileOrigin(x, y);
    const recs: TreeRecord[] = [];
    for (let i = 0; i < 40; i++) {
      const u = ((i * 37) % 40) / 40, v = ((i * 17) % 40) / 40;
      recs.push({
        lon: lon0 + (0.05 + 0.9 * u) * TREE_GRID.dlon, lat: lat0 + (0.05 + 0.9 * v) * TREE_GRID.dlat,
        species: i % species.length,
        height: i % 3 === 0 ? 0 : 3 + (i % 9) * 4, // 0 = unknown: estimated from the girth
        crown: i % 4 === 0 ? 0 : 2 + (i % 7) * 2,
        trunk: i % 5 === 0 ? 0 : 40 + i * 9,
        year: 1950 + i, street: i % 2 === 0,
      });
    }
    const k = `${x}_${y}`;
    tiles.set(k, encodeTile(x, y, recs));
    counts[k] = recs.length;
  }
  const index: TreeIndex = { generated: '2026-12-01T00:00:00Z', source: 'test', license: 'test', grid: TREE_GRID, total: 49 * 40, tiles: counts, species };
  return { index, tiles };
}

type DeckLayer = { id: string; props: { mesh: MeshLike; data: { length: number; attributes: { getPosition: { value: Float32Array }; instanceModelMatrix: { value: Float32Array } } } } };

describe('classic trees layer: every crown stands on a trunk', () => {
  const { index, tiles } = treeFixture();
  let createTreesLayer: typeof import('../web/src/layers/feeds/trees.ts').default;
  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url);
      if (u.includes('/index.json')) return new Response(JSON.stringify(index), { headers: { 'content-type': 'application/json' } });
      const m = /\/(\d+_\d+)\.bin\.gz/.exec(u);
      const b = m && tiles.get(m[1]);
      return b ? new Response(b.slice()) : new Response('missing', { status: 404 });
    });
    createTreesLayer = (await import('../web/src/layers/feeds/trees.ts')).default;
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  /** The deck layers the controller draws at a view, once all wanted tiles are in. */
  async function layersAt(view: Parameters<typeof fakeMap>[0]) {
    const ctl = createTreesLayer();
    const map = fakeMap(view);
    ctl.start(map as never);
    const state = () => (globalThis as { __trees?: { state(): { wanted: string[]; loaded: string[]; pending: string[] } } }).__trees!.state();
    const now = Date.parse('2026-12-14T12:00:00Z');
    for (let k = 0; k < 400; k++) {
      ctl.deckLayers(now + k * 1500); // a new 'now' each time: the wanted list refreshes at most once a second
      await new Promise((r) => setTimeout(r, 2));
      const s = state();
      if (s.wanted.length && s.pending.length === 0 && s.wanted.every((w) => s.loaded.includes(w))) break;
    }
    return ctl.deckLayers(now + 1e6) as unknown as DeckLayer[];
  }

  // all LOD bands: fade-in (13.8–14.2), trunks on (≥ 14.2), simple far crowns, full crowns near (≥ 15.6), close up
  const ZOOMS = [13.9, 14.1, 14.2, 14.6, 15.0, 15.6, 16.2, 17.5];
  for (const zoom of ZOOMS) {
    it(`at zoom ${zoom}`, async () => {
      const layers = await layersAt({ lon: 13.405, lat: 52.52, zoom });
      const crowns = layers.filter((l) => /^trees-(round|cone)-/.test(l.id));
      const trunks = new Map(layers.filter((l) => /^trees-trunk-/.test(l.id)).map((l) => [l.id.replace('trees-trunk-', ''), l]));
      expect(crowns.length).toBeGreaterThan(0);
      const tilesShown = new Set(crowns.map((l) => l.id.replace(/^trees-(round|cone)-/, '')));
      // the near set is 4 tiles; between z14.6 and z16.2 the view also shows farther tiles (the floating-trees case)
      if (zoom >= 14.6 && zoom <= 16.2) expect(tilesShown.size, 'more tiles than the near set (4)').toBeGreaterThan(4);
      // metres per CSS pixel at the centre (MapLibre's 512 px tiles)
      const mpp = (40_075_016.686 * Math.cos((52.52 * Math.PI) / 180)) / (512 * 2 ** zoom);
      for (const c of crowns) {
        const key = c.id.replace(/^trees-(round|cone)-/, '');
        const [cz0] = zRange(c.props.mesh);
        expect(cz0, `${c.id}: crown mesh starts at its base`).toBeCloseTo(0, 6);
        const cpos = c.props.data.attributes.getPosition.value;
        const trunk = trunks.get(key);
        if (!trunk) {
          // only allowed while trees fade in (z13.8–14.2, TRUNK_Z in trees.ts). Known: a 35 m broadleaf's crown starts
          // 10.5 m up, ~3.9 px at z14.1 (at the centre, more near the bottom of a pitched view); the limit is 4.5 px.
          // The regression (trunk-less far tiles from z14.6 on) fails the zoom check below outright.
          let maxGap = 0;
          for (let i = 0; i < c.props.data.length; i++) maxGap = Math.max(maxGap, cpos[i * 3 + 2]);
          expect(zoom, `${c.id}: crowns without trunks at z${zoom}`).toBeLessThan(14.2);
          expect(maxGap / mpp, `${c.id}: crowns without trunks, gap ${maxGap.toFixed(1)} m = ${(maxGap / mpp).toFixed(2)} px at z${zoom}`).toBeLessThan(4.5);
          continue;
        }
        // the trunk of the same tree (same position) reaches the crown base and starts on the ground
        const [tz0, tz1] = zRange(trunk.props.mesh);
        const tpos = trunk.props.data.attributes.getPosition.value, tmat = trunk.props.data.attributes.instanceModelMatrix.value;
        const top = new Map<string, [number, number]>();
        for (let i = 0; i < trunk.props.data.length; i++) {
          const k = `${tpos[i * 3].toFixed(7)},${tpos[i * 3 + 1].toFixed(7)}`;
          const z0 = tpos[i * 3 + 2] + tz0 * tmat[i * 12 + 8], z1 = tpos[i * 3 + 2] + tz1 * tmat[i * 12 + 8];
          const o = top.get(k);
          if (!o || z1 > o[1]) top.set(k, [z0, z1]);
        }
        for (let i = 0; i < c.props.data.length; i++) {
          const t = top.get(`${cpos[i * 3].toFixed(7)},${cpos[i * 3 + 1].toFixed(7)}`);
          expect(t, `${c.id}#${i}: trunk under the crown`).toBeDefined();
          expect(t![0], `${c.id}#${i}: trunk starts on the ground`).toBeCloseTo(0, 3);
          expect(t![1], `${c.id}#${i}: trunk reaches the crown`).toBeGreaterThanOrEqual(cpos[i * 3 + 2] - 1e-3);
        }
      }
    });
  }

  it('trunks appear exactly where the crowns would float by a pixel or more', async () => {
    // below the trunk zoom (13.8) the tallest crown base (estimated trees up to 26 m: base 7.8 m) must be sub-pixel
    const layers = await layersAt({ lon: 13.405, lat: 52.52, zoom: 13.75 });
    expect(layers.some((l) => /^trees-trunk-/.test(l.id))).toBe(false);
    const layers2 = await layersAt({ lon: 13.405, lat: 52.52, zoom: 13.85 });
    expect(layers2.some((l) => /^trees-trunk-/.test(l.id))).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ classic: meshes
describe('classic meshes stand on the ground', () => {
  it('Wall slabs, rows and the watchtower start at z = 0 and reach their documented heights', () => {
    for (const [name, m, h] of [['slab', SLAB, SLAB_H], ['row', ROW, SLAB_H], ['row mural', ROW_MURAL, SLAB_H], ['tower', TOWER, TOWER_H], ...SLAB_MURAL.map((s, i) => [`mural ${i}`, s, SLAB_H] as const)] as const) {
      const [lo, hi] = zRange(m);
      expect(lo, `${name} base`).toBeCloseTo(0, 6);
      expect(hi, `${name} top`).toBeCloseTo(h, 1);
    }
  });

  it('Christmas trees: trunk on the ground, the lowest tier reaches below the trunk top, star on the top tier', () => {
    for (const m of [TREE_MESH, TREE_LO]) {
      const [lo, hi] = zRange(m);
      expect(lo).toBeCloseTo(0, 6);
      expect(hi).toBeCloseTo(TIERS[TIERS.length - 1][2], 6);
    }
    // trunk top (0.16) is above the lowest tier's skirt (0.09): no gap between trunk and tree
    expect(TIERS[0][1]).toBeLessThan(0.16);
    // tiers overlap: each tier starts below the apex of the one under it
    for (let i = 1; i < TIERS.length; i++) expect(TIERS[i][1]).toBeLessThan(TIERS[i - 1][2]);
    // the star (drawn at STAR_Z × size on its own layer) touches the top tier's apex
    const [slo] = zRange(STAR_MESH);
    expect(slo).toBeLessThanOrEqual(TIERS[TIERS.length - 1][2] + 1e-6);
    expect(STAR_Z).toBeGreaterThan(TIERS[TIERS.length - 1][2] - 0.05);
  });

  it('every 3D landmark model starts at its ground (min z = 0)', () => {
    const { header, meshes } = decodeLandmarks(new Uint8Array(zlib.gunzipSync(fs.readFileSync('web/src/assets/landmarks3d.bin.gz'))));
    expect(header.landmarks.length).toBeGreaterThan(10);
    for (const [i, l] of header.landmarks.entries()) {
      const p = meshes[i].pos;
      let lo = Infinity;
      for (let k = 2; k < p.length; k += 4) lo = Math.min(lo, p[k]);
      expect(lo / header.posScale, `${l.key} base`).toBeCloseTo(0, 1);
    }
    // and the layer draws them with the origin on the ground (coordinateOrigin z = 0)
    expect(fs.readFileSync('web/src/layers/feeds/landmarks3d.ts', 'utf8')).toMatch(/coordinateOrigin: \[l\.origin\[0\], l\.origin\[1\], 0\]/);
  });

  it('far skyline: buildings stand on the ground; raised parts sit on another building', () => {
    const { frame, buildings } = decodeFar(new Uint8Array(zlib.gunzipSync(fs.readFileSync('web/src/assets/far-buildings.bin.gz'))));
    type Box = { b: (typeof buildings)[number]; x0: number; y0: number; x1: number; y1: number };
    const boxes: Box[] = buildings.map((b) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of b.rings[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      return { b, x0, y0, x1, y1 };
    });
    const lifted = boxes.filter((o) => o.b.minHeight > 0);
    expect(lifted.length / buildings.length, 'share of raised parts').toBeLessThan(0.02);
    // a grid of 200 m cells for the neighbour search
    const cell = new Map<string, Box[]>();
    for (const o of boxes) if (o.b.minHeight === 0) for (let gx = Math.floor(o.x0 / 200); gx <= Math.floor(o.x1 / 200); gx++) for (let gy = Math.floor(o.y0 / 200); gy <= Math.floor(o.y1 / 200); gy++) {
      const k = `${gx},${gy}`; (cell.get(k) ?? cell.set(k, []).get(k)!).push(o);
    }
    const unsupported = lifted.filter((o) => {
      const near = cell.get(`${Math.floor((o.x0 + o.x1) / 400)},${Math.floor((o.y0 + o.y1) / 400)}`) ?? [];
      // touching or overlapping a ground-standing building that is at least as tall as the part's underside
      return !near.some((g) => g.x0 <= o.x1 + 2 && g.x1 >= o.x0 - 2 && g.y0 <= o.y1 + 2 && g.y1 >= o.y0 - 2 && g.b.height >= o.b.minHeight - 0.5);
    });
    const where = unsupported.slice(0, 5).map((o) => `${(frame.west + o.x0 / frame.kx).toFixed(5)},${(frame.south + o.y0 / frame.ky).toFixed(5)} base ${o.b.minHeight} m`);
    // Dec 2026: 133 of ~65k (0.2 %) raised parts have no ground-standing building under them in the generalised asset
    // (canopies, passages, or a supporting building dropped by the generalisation); a broken min-height would be thousands
    expect(unsupported.length / buildings.length, `raised far-skyline parts with nothing under them (${unsupported.length}): ${where.join('; ')}`).toBeLessThan(0.003);
  });

  const B3D = 'data/buildings3d/index.json';
  it.skipIf(!fs.existsSync(B3D))('official LoD2 buildings (buildings3d): every building starts at its ground', () => {
    const index = JSON.parse(fs.readFileSync(B3D, 'utf8')) as B3dIndex;
    let checked = 0;
    for (const t of index.tiles) {
      const raw = zlib.gunzipSync(fs.readFileSync(`data/buildings3d/${t.file}`));
      const m = decodeB3dTile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), t.vertices, t.triangles);
      // heights are relative to each building's ground; group the vertices by building (seed, height) and take the minimum
      const low = new Map<number, number>();
      for (let v = 0; v < t.vertices; v++) {
        const z = m.pos[v * 4 + 2] / index.posScale, k = m.attr[v * 4] * 256 + m.attr[v * 4 + 1];
        low.set(k, Math.min(low.get(k) ?? Infinity, z));
      }
      for (const [k, z] of low) expect(Math.abs(z), `tile ${t.id}, building group ${k}: base at ${z.toFixed(2)} m`).toBeLessThan(0.5);
      checked += low.size;
    }
    expect(checked).toBeGreaterThan(100);
  });
});

// ------------------------------------------------------------------------------------------------ classic: pixel ratio
describe('MapLibre and deck render at one pixel ratio', () => {
  const main = fs.readFileSync('web/src/main.ts', 'utf8');
  it('main.ts gives the map and the overlay the same ratio and never changes it at runtime', () => {
    const mapRatio = /new maplibregl\.Map\(\{[\s\S]*?pixelRatio:\s*([^,\n]+)/.exec(main)?.[1].trim();
    const deckRatio = /new MapboxOverlay\(\{[^)]*?useDevicePixels:\s*([^,\n}]+)/.exec(main)?.[1].trim();
    expect(mapRatio, 'Map pixelRatio option').toBeDefined();
    expect(deckRatio, 'MapboxOverlay useDevicePixels').toBe(mapRatio);
    // an adaptive ratio (setPixelRatio on slow frames) would move the map away from deck again
    expect(main).not.toMatch(/adaptPixelRatio\(\s*map/);
    expect(main).not.toMatch(/setPixelRatio\(/);
  });

  it('initialPixelRatio is the device ratio capped at 2, whatever the window size (no pixel budget)', async () => {
    vi.stubGlobal('location', { search: '' });
    const win: { devicePixelRatio: number; innerWidth: number; innerHeight: number } = { devicePixelRatio: 1, innerWidth: 1100, innerHeight: 700 };
    vi.stubGlobal('window', win);
    try {
      const { initialPixelRatio } = await import('../web/src/map/quality.ts');
      for (const dpr of [1, 1.25, 1.5, 2, 3])
        for (const [w, h] of [[800, 600], [1440, 900], [1920, 1080], [3840, 2160]]) {
          Object.assign(win, { devicePixelRatio: dpr, innerWidth: w, innerHeight: h });
          // interleaved deck follows window.devicePixelRatio (capped like the map by the cap below), so the map must too
          expect(initialPixelRatio(), `dpr ${dpr} at ${w}×${h}`).toBe(Math.min(dpr, 2));
        }
    } finally { vi.unstubAllGlobals(); }
  });
});

// ------------------------------------------------------------------------------------------------ engine (Three.js)
/** The engine's baked city: tracked under engine/cities/berlin/city/, or the local bake in data/city/. */
const CITY_DIR = ['engine/cities/berlin/city', 'data/city'].find((d) => fs.existsSync(`${d}/meta.json`));
const readCity = (rel: string): ArrayBuffer | null => {
  for (const f of [`${CITY_DIR}/${rel}.gz`, `${CITY_DIR}/${rel}`]) {
    if (!fs.existsSync(f)) continue;
    let b = fs.readFileSync(f);
    if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  return null;
};

describe.skipIf(!CITY_DIR)('engine: baked buildings and trees sit at terrain height', () => {
  // the same decoding and maths as engine/web/src/engine/tiles.ts (City.init, City.height, City.build)
  const meta = CITY_DIR ? JSON.parse(fs.readFileSync(`${CITY_DIR}/meta.json`, 'utf8')) : null;
  const H = (() => {
    if (!meta) return new Float32Array();
    const h = decodeHeight(readCity('height.bin')!, meta.gw, meta.gh);
    return Float32Array.from(h, (v) => v / 16);
  })();
  const height = (x: number, z: number) => {
    const m = meta, fx = Math.min(Math.max((x - m.gx0) / m.cell, 0), m.gw - 1.001), fn = Math.min(Math.max((-z - m.gn0) / m.cell, 0), m.gh - 1.001);
    const i = fx | 0, j = fn | 0, a = fx - i, b = fn - j, o = j * m.gw + i;
    return (H[o] * (1 - a) + H[o + 1] * a) * (1 - b) + (H[o + m.gw] * (1 - a) + H[o + m.gw + 1] * a) * b;
  };
  /** Mitte and a ring of tiles out to the edge of the city, plus the hilly west (Teufelsberg, Grunewald). */
  const sample = (kind: 'b' | 't'): [number, number][] => {
    const have: [number, number][] = meta.tiles[kind];
    const want = [[0, 0], [-1, 0], [0, -1], [1, 1], [-2, 1], [3, -2], [-6, -1], [-9, 0], [-12, -3], [5, 4], [8, -6], [-4, 7], [12, 2]];
    const set = new Set(have.map(([x, y]) => `${x}_${y}`));
    return want.filter(([x, y]) => set.has(`${x}_${y}`)) as [number, number][];
  };

  it('has the tiles to check', () => {
    expect(sample('b').length).toBeGreaterThan(6);
    expect(sample('t').length).toBeGreaterThan(6);
  });

  it('every building in sampled tiles stands on the ground (base at the terrain under it, ±1.5 m)', () => {
    let n = 0;
    const bad: string[] = [];
    for (const [tx, ty] of sample('b')) {
      const buf = readCity(`b/${tx}_${ty}.bin`);
      if (!buf) continue;
      const { s } = decodeCityTile(buf);
      const cx = tx * 1000 + 500, cz = -(ty * 1000 + 500);
      const I = s.info as Int16Array; // per building: x0, n0, x1, n1 (local, 1/4 m), base, top (1/4 m), name
      for (let k = 0; k < I.length; k += 7) {
        const x0 = cx + I[k] / 4, x1 = cx + I[k + 2] / 4, z1 = cz - I[k + 1] / 4, z0 = cz - I[k + 3] / 4, base = I[k + 4] / 4;
        if (x1 - x0 > 250 || z1 - z0 > 250 || x1 - x0 < 0 || z1 - z0 < 0) continue; // complexes and bridges span valleys
        // the bake puts a building's base at the lowest terrain under its footprint
        let lo = Infinity, hi = -Infinity;
        for (const [fx, fz] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) { const h = height(x0 + (x1 - x0) * fx, z0 + (z1 - z0) * fz); lo = Math.min(lo, h); hi = Math.max(hi, h); }
        n++;
        if (base > hi + 1.5 || base < lo - 1.5) bad.push(`${tx}_${ty}#${k / 7}: base ${base.toFixed(1)} m, terrain ${lo.toFixed(1)}–${hi.toFixed(1)} m`);
      }
    }
    expect(n).toBeGreaterThan(1000);
    // a handful of odd footprints (on embankments, over a cutting) are tolerated; a shift of the whole tile is not
    expect(bad.length / n, `buildings off the ground: ${bad.slice(0, 8).join('; ')}`).toBeLessThan(0.005);
  });

  // The bake extends walls 4 m below each building's base (extrude/gable `below`, bake.py) so slopes show no gap.
  const SKIRT = 4;
  it('building meshes: each building reaches down to its base, and no deeper than the 4 m foundation skirt', () => {
    for (const [tx, ty] of sample('b').slice(0, 5)) {
      const buf = readCity(`b/${tx}_${ty}.bin`);
      if (!buf) continue;
      const { s } = decodeCityTile(buf);
      const p = s.p as Int16Array, I = s.info as Int16Array, cx = tx * 1000 + 500, cz = -(ty * 1000 + 500);
      // boxes in a 50 m grid; vertex y in metres (tiles.ts geom(): normalized int16 × 32767/16 → value / 16)
      const G = 50, grid = new Map<string, number[]>();
      const nb = I.length / 7, lowest = new Float64Array(nb).fill(Infinity);
      for (let b = 0; b < nb; b++) {
        const k = b * 7, x0 = I[k] / 4, x1 = I[k + 2] / 4, n0 = I[k + 1] / 4, n1 = I[k + 3] / 4;
        for (let gx = Math.floor(x0 / G); gx <= Math.floor(x1 / G); gx++) for (let gy = Math.floor(n0 / G); gy <= Math.floor(n1 / G); gy++) {
          const key = `${gx},${gy}`; (grid.get(key) ?? grid.set(key, []).get(key)!).push(b);
        }
      }
      let below = 0;
      for (let v = 0; v < p.length; v += 4) {
        const x = p[v] / 16, y = p[v + 1] / 16, n = -p[v + 2] / 16; // local x east, n north of the tile centre
        let minBase = Infinity;
        for (const b of grid.get(`${Math.floor(x / G)},${Math.floor(n / G)}`) ?? []) {
          const k = b * 7;
          if (x < I[k] / 4 - 0.3 || x > I[k + 2] / 4 + 0.3 || n < I[k + 1] / 4 - 0.3 || n > I[k + 3] / 4 + 0.3) continue;
          minBase = Math.min(minBase, I[k + 4] / 4);
          lowest[b] = Math.min(lowest[b], y);
        }
        if (Number.isFinite(minBase) && y < minBase - SKIRT - 0.3) below++;
      }
      void cx; void cz;
      // a few vertices of detailed models (bake.py `models`) dip further; a sunk building would be hundreds
      expect(below / (p.length / 4), `tile ${tx}_${ty}: vertices deeper than the skirt under their building's base (${below})`).toBeLessThan(5e-4);
      let floating = 0;
      for (let b = 0; b < nb; b++) if (Number.isFinite(lowest[b]) && lowest[b] > I[b * 7 + 4] / 4 + 0.3) floating++;
      expect(floating / nb, `tile ${tx}_${ty}: buildings whose mesh starts above their base`).toBeLessThan(0.002);
    }
  });

  it('every tree in sampled tiles stands on the terrain (±0.6 m)', () => {
    let n = 0;
    const bad: string[] = [];
    for (const [tx, ty] of sample('t')) {
      const buf = readCity(`t/${tx}_${ty}.bin`);
      if (!buf) continue;
      const { s } = decodeCityTile(buf);
      if (!s.t) continue;
      const T = s.t as Int16Array, cx = tx * 1000 + 500, cz = -(ty * 1000 + 500);
      for (let k = 0; k < T.length; k += 4) {
        // trees.ts: world = tile centre + inst.xyz / 16; the tree geometry starts at y = 0
        const x = cx + T[k] / 16, y = T[k + 1] / 16, z = cz + T[k + 2] / 16;
        const h = height(x, z);
        n++;
        if (Math.abs(y - h) > 0.6) bad.push(`${tx}_${ty}#${k / 4}: y ${y.toFixed(2)} vs terrain ${h.toFixed(2)}`);
      }
    }
    expect(n).toBeGreaterThan(1000);
    expect(bad.length / n, `trees off the ground: ${bad.slice(0, 8).join('; ')}`).toBeLessThan(0.002);
  });
});
