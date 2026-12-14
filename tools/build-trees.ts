// Build the compact tree tiles from Baumbestand Berlin (street + park trees, WFS, Datenlizenz Deutschland – Zero 2.0).
//
//   tsx tools/build-trees.ts [--out data/trees] [--page 50000] [--pause 1500] [--max-age-days N]
//
// --max-age-days N: do nothing if <out>/index.json was built less than N days ago (the data changes a few times a
// year; CI caches data/trees per month and passes --max-age-days 30, so the WFS is asked about once a month).
//
// Pages through both feature types (strassenbaeume, anlagenbaeume) sequentially as gzipped CSV, only the columns we
// use, sorted by gisid so paging is stable, with a pause between pages. EPSG:25833 → EPSG:4326 with our own UTM
// inverse (shared/trees.ts). Output: <out>/index.json (grid, species table, tile counts) and one gzip tile per grid
// cell, <out>/<ix>_<iy>.bin.gz (format in shared/trees.ts). ~960k trees, ~1 min, no raw download is kept.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { inBerlin } from '../shared/geo.ts';
import {
  TREE_GRID, encodeTile, speciesGroup, tileKey, tileOf, utm33ToLonLat,
  type TreeIndex, type TreeRecord, type TreeSpecies,
} from '../shared/trees.ts';

export const WFS_URL = 'https://gdi.berlin.de/services/wfs/baumbestand';
const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental)';
const LAYERS = [
  { name: 'baumbestand:strassenbaeume', street: true },
  { name: 'baumbestand:anlagenbaeume', street: false },
];
const COLUMNS = ['gisid', 'art_dtsch', 'art_bot', 'gattung', 'art_gruppe', 'pflanzjahr', 'kronedurch', 'stammumfg', 'baumhoehe', 'geom'];

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

/** RFC 4180 CSV → rows (quoted fields may hold commas, quotes and newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', i = 0, quoted = false;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(layer: string, start: number, count: number): Promise<string> {
  const q = new URLSearchParams({
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: layer, OUTPUTFORMAT: 'csv',
    PROPERTYNAME: COLUMNS.join(','), SORTBY: 'gisid', COUNT: String(count), STARTINDEX: String(start),
  });
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`${WFS_URL}?${q}`, { headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${r.headers.get('x-deny-reason') ?? ''}`.trim());
      const text = await r.text();
      if (!text.startsWith('FID,')) throw new Error(`unexpected response: ${text.slice(0, 200)}`);
      return text;
    } catch (e) {
      if (attempt >= 4) throw e;
      console.warn(`  ${layer} @${start}: ${e}; retry ${attempt} in ${attempt * 10} s`);
      await sleep(attempt * 10_000);
    }
  }
}

const num = (s: string | undefined) => { const v = parseFloat(s ?? ''); return Number.isFinite(v) && v > 0 ? v : 0; };

async function main() {
  const out = arg('out', 'data/trees');
  const page = +arg('page', '50000');
  const pause = +arg('pause', '1500');
  const maxAgeDays = +arg('max-age-days', '0');
  const t0 = Date.now();
  if (maxAgeDays > 0) {
    try {
      const prev = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as TreeIndex;
      const ageDays = (Date.now() - Date.parse(prev.generated)) / 86_400_000;
      const files = Object.keys(prev.tiles).filter((k) => fs.existsSync(path.join(out, `${k}.bin.gz`))).length;
      if (ageDays < maxAgeDays && files === Object.keys(prev.tiles).length && prev.total > 100_000) {
        console.log(`trees: ${out} is ${ageDays.toFixed(1)} days old (< ${maxAgeDays}), ${prev.total.toLocaleString('en')} trees: keeping it`);
        return;
      }
    } catch { /* no previous build: build */ }
  }

  const speciesIdx = new Map<string, number>();
  const species: TreeSpecies[] = [];
  const tiles = new Map<string, { ix: number; iy: number; recs: TreeRecord[] }>();
  let kept = 0, outside = 0, noGeom = 0;

  for (const layer of LAYERS) {
    let layerRows = 0;
    for (let start = 0; ; start += page) {
      const rows = parseCsv(await fetchPage(layer.name, start, page));
      const head = rows.shift()!;
      const col = Object.fromEntries(head.map((h, i) => [h, i]));
      for (const r of rows) {
        if (r.length < head.length) continue;
        const gisid = r[col.gisid];
        if (/^0+_0+$/.test(gisid)) continue; // placeholder record without data
        const m = /POINT \(([-\d.]+) ([-\d.]+)\)/.exec(r[col.geom]);
        if (!m) { noGeom++; continue; }
        const [lon, lat] = utm33ToLonLat(+m[1], +m[2]);
        if (!inBerlin(lon, lat)) { outside++; continue; }
        const de = r[col.art_dtsch].trim(), bot = r[col.art_bot].trim();
        // some records name the species only in art_bot ("Ginkgo biloba, Ginkgo"): take the genus from there
        const genus = r[col.gattung].trim() || (/^[A-Z][a-z]+/.exec(bot)?.[0] ?? '');
        const key = `${de}|${bot}|${genus}`;
        let si = speciesIdx.get(key);
        if (si === undefined) {
          si = species.length;
          speciesIdx.set(key, si);
          species.push([de, bot, genus, speciesGroup(genus, bot, r[col.art_gruppe] ?? '')]);
        }
        const year = Math.round(num(r[col.pflanzjahr]));
        const rec: TreeRecord = {
          lon, lat, species: si, street: layer.street,
          height: num(r[col.baumhoehe]), crown: num(r[col.kronedurch]), trunk: num(r[col.stammumfg]), year,
        };
        const [ix, iy] = tileOf(lon, lat);
        const k = tileKey(ix, iy);
        let t = tiles.get(k);
        if (!t) tiles.set(k, (t = { ix, iy, recs: [] }));
        t.recs.push(rec);
        kept++;
      }
      layerRows += rows.length;
      console.log(`  ${layer.name}: ${layerRows.toLocaleString('en')} rows (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      if (rows.length < page) break;
      await sleep(pause);
    }
  }
  if (species.length > 65535) throw new Error(`too many species (${species.length}) for u16`);
  if (kept < 100_000) throw new Error(`only ${kept} trees: the WFS answered, but not with the full data set`);

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  let bytes = 0, biggest = 0;
  const counts: Record<string, number> = {};
  for (const [k, t] of [...tiles].sort(([a], [b]) => a.localeCompare(b))) {
    // west→east within the tile so neighbours sit close in each column (smaller after gzip)
    t.recs.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
    const gz = zlib.gzipSync(encodeTile(t.ix, t.iy, t.recs), { level: 9 });
    fs.writeFileSync(path.join(out, `${k}.bin.gz`), gz);
    counts[k] = t.recs.length;
    bytes += gz.length;
    biggest = Math.max(biggest, gz.length);
  }
  const index: TreeIndex = {
    generated: new Date().toISOString(),
    source: `${WFS_URL} (strassenbaeume, anlagenbaeume)`,
    license: 'Datenlizenz Deutschland – Zero – Version 2.0 (dl-de/zero-2-0)',
    grid: TREE_GRID, total: kept, tiles: counts, species,
  };
  const idx = JSON.stringify(index);
  fs.writeFileSync(path.join(out, 'index.json'), idx);
  const groups = [0, 0, 0, 0, 0];
  for (const t of tiles.values()) for (const r of t.recs) groups[species[r.species][3]]++;
  console.log(`trees: ${kept.toLocaleString('en')} kept (${outside} outside the Berlin bbox, ${noGeom} without geometry), ${species.length} species`);
  console.log(`groups: deciduous ${groups[0]}, conifer ${groups[1]}, deciduous conifer ${groups[2]}, evergreen broadleaf ${groups[3]}, unknown ${groups[4]}`);
  console.log(`wrote ${tiles.size} tiles to ${out}: ${(bytes / 1e6).toFixed(1)} MB (largest ${(biggest / 1e3).toFixed(0)} kB) + index ${(idx.length / 1e3).toFixed(0)} kB in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
