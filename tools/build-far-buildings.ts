// Build the city-wide "far skyline": a generalised copy of every OSM building in Berlin, rendered from z9.5 to z13.6
// where OpenFreeMap's own `building` layer (z13+) is not there yet (web/src/map/far-buildings.ts).
//
//   tsx tools/build-far-buildings.ts [--out web/src/assets/far-buildings.bin.gz] [--cache data/far-buildings-cache]
//                                    [--pause 120] [--grid 3] [--refresh]
//
// 1. Reads the current tile URL from the OpenFreeMap TileJSON (https://tiles.openfreemap.org/planet, the same source
//    the base-map style uses), then fetches the Berlin bbox at z13 (~240 tiles) and z14 (~950 tiles) one by one with
//    a pause. Raw tiles are cached under --cache (per tile version), so reruns don't hit the server.
// 2. z13 tiles hold Planetiler's merged building outlines (touching buildings unioned into blocks) but no attributes
//    (every z13 building would be 10 m); z14 tiles hold each building with render_height / render_min_height. Each
//    z14 building (by centroid) lends its height to the z13 block it stands in; a block gets the area-weighted median.
//    Buildings clearly taller than their block (towers, spires, the Fernsehturm's parts) keep their own extrusion.
// 3. Generalises: clips to the tile (no duplicates from the tile buffer), snaps to a --grid metre lattice (≥ 30 m to
//    1 m), drops collinear points, small courtyards and tiny low footprints; heights rounded to 0.5 m.
// 4. Writes one gzip binary (format in shared/far-buildings.ts), ~1–2 MB, committed as a Vite asset.
//    Data © OpenStreetMap contributors (ODbL), tiles OpenFreeMap / OpenMapTiles.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { BERLIN } from '../shared/geo.ts';
import { clipRing, decodeMvtLayer, encodeFar, ringArea, snapRing, type FarBuilding } from '../shared/far-buildings.ts';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental; far-skyline build, cached)';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const OUT = arg('out', 'web/src/assets/far-buildings.bin.gz');
const CACHE = arg('cache', 'data/far-buildings-cache');
const PAUSE = Number(arg('pause', '120'));
const GRID = Number(arg('grid', '3'));
const REFRESH = process.argv.includes('--refresh');

/** Generalisation thresholds (metres / m²). */
export const RULES = {
  towerHeight: 30, // ≥ this: keep 1 m precision
  minArea: (h: number) => (h >= 30 ? 0 : h >= 15 ? 40 : h >= 8 ? 90 : 160), // footprint floor by height
  minHole: 400, // courtyards smaller than this are filled
  defaultHeight: 9, // a block none of whose z14 buildings could be matched
  exceptionRise: 5, // a building this much taller than its block (and …)
  exceptionShare: 0.3, // … this share of the block height) keeps its own extrusion
  looseMinHeight: 12, // buildings outside every z13 block: only these (the merge dropped the small ones)
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getBytes(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(60_000) });
      if (r.status === 404 || r.status === 204) return new Uint8Array(0);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      if (attempt >= 4) throw e;
      console.warn(`  retry ${attempt} ${url}: ${e instanceof Error ? e.message : e}`);
      await sleep(2000 * attempt);
    }
  }
}

type Ring = [number, number][];
interface Piece { rings: Ring[]; h: number; mh: number; area: number; c: [number, number] }

/** Area-weighted median of [value, weight] pairs. */
export function weightedMedian(items: [number, number][]): number {
  if (!items.length) return NaN;
  const s = items.slice().sort((a, b) => a[0] - b[0]);
  const total = s.reduce((t, [, w]) => t + w, 0);
  let acc = 0;
  for (const [v, w] of s) { acc += w; if (acc >= total / 2) return v; }
  return s[s.length - 1][0];
}

export function pointInRing([x, y]: [number, number], r: Ring): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function centroid(r: Ring): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
  }
  return a ? [cx / (3 * a), cy / (3 * a)] : r[0];
}

async function main() {
  const b = BERLIN.bounds;
  const tj = JSON.parse(new TextDecoder().decode(await getBytes(TILEJSON))) as { tiles: string[] };
  const template = tj.tiles[0];
  const version = template.match(/planet\/([^/]+)\//)?.[1] ?? 'unknown';
  console.log(`OpenFreeMap tiles ${version}`);
  // local metre frame: whole metres from the bbox's south-west corner
  const kx = Math.cos((BERLIN.center.lat * Math.PI) / 180) * 111_320, ky = 110_574;
  const frame = { west: b.west, south: b.south, kx, ky };
  const stats = { fetched: 0, blocks: 0, blocksNoData: 0, pieces: 0, piecesInBlock: 0, exceptions: 0, small: 0, collapsed: 0, holesDropped: 0, vertsOut: 0 };

  /** Every polygon (outer + holes, in metres, outer counter-clockwise) of the `building` layer at zoom z. */
  async function readZoom(z: number, each: (rings: Ring[], props: Record<string, unknown>) => void) {
    const n = 2 ** z;
    const lon2x = (lon: number) => ((lon + 180) / 360) * n;
    const lat2y = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n; };
    const x2lon = (x: number) => (x / n) * 360 - 180;
    const y2lat = (y: number) => { const m = Math.PI - (2 * Math.PI * y) / n; return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(m) - Math.exp(-m))); };
    const x0 = Math.floor(lon2x(b.west)), x1 = Math.floor(lon2x(b.east));
    const y0 = Math.floor(lat2y(b.north)), y1 = Math.floor(lat2y(b.south));
    const total = (x1 - x0 + 1) * (y1 - y0 + 1);
    const cacheDir = path.join(CACHE, version, String(z));
    fs.mkdirSync(cacheDir, { recursive: true });
    let done = 0;
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const file = path.join(cacheDir, `${tx}_${ty}.pbf`);
        let bytes: Uint8Array;
        if (!REFRESH && fs.existsSync(file)) bytes = new Uint8Array(fs.readFileSync(file));
        else {
          bytes = await getBytes(template.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty)));
          fs.writeFileSync(file, bytes);
          stats.fetched++;
          await sleep(PAUSE);
        }
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(zlib.gunzipSync(bytes));
        if (++done % 100 === 0) console.log(`  z${z}: ${done}/${total} tiles`);
        const layer = bytes.length ? decodeMvtLayer(bytes, 'building') : null;
        if (!layer) continue;
        const E = layer.extent;
        // tile px → metres (linear within one tile: < 1 m off at z13)
        const lonA = x2lon(tx), lonB = x2lon(tx + 1), latA = y2lat(ty), latB = y2lat(ty + 1);
        const toM = ([px, py]: [number, number]): [number, number] => [
          (lonA + ((lonB - lonA) * px) / E - b.west) * kx,
          (latA + ((latB - latA) * py) / E - b.south) * ky,
        ];
        for (const f of layer.features) {
          if (f.props.hide_3d) continue;
          let poly: Ring[] | null = null;
          for (const ring of f.rings) {
            // clip to the tile, so the tile buffer doesn't duplicate buildings
            const c = clipRing(ring, 0, 0, E, E);
            if (c.length < 3) continue;
            const m = c.map(toM).reverse(); // y flips (tile px point down), so reverse to keep outer rings counter-clockwise
            if (ringArea(m) > 0) { if (poly) each(poly, f.props); poly = [m]; } else if (poly) poly.push(m);
          }
          if (poly) each(poly, f.props);
        }
      }
    }
  }

  // 1. z13: Planetiler has already merged touching buildings into block outlines, but they carry no attributes.
  const blocks: { rings: Ring[]; bbox: [number, number, number, number]; hs: [number, number][] }[] = [];
  await readZoom(13, (rings) => {
    const o = rings[0];
    const xs = o.map((p) => p[0]), ys = o.map((p) => p[1]);
    blocks.push({ rings, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], hs: [] });
  });
  const CELL = 250;
  const index = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cy * 10_000 + cx;
  blocks.forEach((bl, i) => {
    for (let cy = Math.floor(bl.bbox[1] / CELL); cy <= Math.floor(bl.bbox[3] / CELL); cy++)
      for (let cx = Math.floor(bl.bbox[0] / CELL); cx <= Math.floor(bl.bbox[2] / CELL); cx++) {
        const k = key(cx, cy);
        (index.get(k) ?? index.set(k, []).get(k)!).push(i);
      }
  });
  const blockAt = (p: [number, number]): number => {
    for (const i of index.get(key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))) ?? []) {
      const bl = blocks[i];
      if (p[0] < bl.bbox[0] || p[0] > bl.bbox[2] || p[1] < bl.bbox[1] || p[1] > bl.bbox[3]) continue;
      if (pointInRing(p, bl.rings[0]) && !bl.rings.slice(1).some((h) => pointInRing(p, h))) return i;
    }
    return -1;
  };

  // 2. z14: every building with its height. Each lends its height to the block it stands in.
  const pieces: (Piece & { block: number })[] = [];
  await readZoom(14, (rings, props) => {
    const h = Math.max(0, Number(props.render_height ?? 10)), mh = Math.max(0, Number(props.render_min_height ?? 0));
    if (h <= mh) return;
    const area = ringArea(rings[0]);
    const c = centroid(rings[0]);
    const block = blockAt(c);
    stats.pieces++;
    if (block >= 0) { stats.piecesInBlock++; if (mh === 0) blocks[block].hs.push([h, area]); }
    pieces.push({ rings, h, mh, area, c, block });
  });

  // 3. Blocks at the area-weighted median height of their buildings; buildings clearly taller than their block
  //    (towers, church spires, the Fernsehturm's parts) or outside any block stay as their own extrusion.
  const out: FarBuilding[] = [];
  const emit = (rings: Ring[], h: number, mh: number) => {
    const g = h >= RULES.towerHeight ? 1 : GRID;
    const outer = snapRing(rings[0], g);
    if (!outer.length) { stats.collapsed++; return; }
    if (ringArea(outer) < RULES.minArea(h)) { stats.small++; return; }
    const rs = [outer];
    for (const hole of rings.slice(1)) {
      const s = snapRing(hole, g);
      if (s.length && -ringArea(s) >= RULES.minHole) rs.push(s); else stats.holesDropped++;
    }
    stats.vertsOut += rs.reduce((t, r) => t + r.length, 0);
    out.push({ height: Math.round(h * 2) / 2, minHeight: Math.round(mh * 2) / 2, rings: rs });
  };
  const blockH = blocks.map((bl) => {
    const m = weightedMedian(bl.hs);
    if (Number.isNaN(m)) stats.blocksNoData++;
    return Number.isNaN(m) ? RULES.defaultHeight : m;
  });
  blocks.forEach((bl, i) => { stats.blocks++; emit(bl.rings, blockH[i], 0); });
  for (const p of pieces) {
    const bh = p.block >= 0 ? blockH[p.block] : 0;
    if (p.h - bh < Math.max(RULES.exceptionRise, RULES.exceptionShare * bh)) continue;
    if (p.block < 0 && p.h < RULES.looseMinHeight) continue; // tiny loose sheds/garages the z13 merge dropped
    stats.exceptions++;
    emit(p.rings, p.h, p.mh);
  }

  // spatial order (row-major 1 km cells) keeps the delta chain short and compresses well
  const cell = (r: Ring) => Math.floor(r[0][1] / 1000) * 100 + Math.floor(r[0][0] / 1000);
  out.sort((a, b2) => cell(a.rings[0]) - cell(b2.rings[0]) || a.rings[0][0][0] - b2.rings[0][0][0]);
  const raw = encodeFar(frame, out);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, gz);
  console.log(JSON.stringify(stats));
  console.log(`wrote ${OUT}: ${out.length} extrusions, ${stats.vertsOut} vertices, ${(raw.length / 1e6).toFixed(2)} MB raw, ${(gz.length / 1e6).toFixed(2)} MB gzip (tiles ${version})`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build-far-buildings.ts')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
