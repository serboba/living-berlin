// Berlin street and park trees (Baumbestand Berlin): reprojection and the compact tile format shared by the build
// tool (tools/build-trees.ts), the web layer (web/src/layers/feeds/trees.ts) and the tests.
//
// Tiles cover a fixed lon/lat grid over Berlin. One tile file (data/trees/<ix>_<iy>.bin.gz, gzip) holds a 40-byte
// header and then struct-of-arrays columns, which gzip well:
//
//   u32 magic 'LBT1' · u32 count · u32 streetCount · u32 reserved · f64 lon0 · f64 lat0 · f64 reserved
//   u16 x[count]        position in the tile, 0..65535 across TILE_DLON (≈ 2 cm)
//   u16 y[count]        0..65535 across TILE_DLAT
//   u16 species[count]  index into TreeIndex.species
//   u8  height[count]   metres × 2 (0 = unknown)
//   u8  crown[count]    crown diameter, metres × 2 (0 = unknown)
//   u8  trunk[count]    trunk circumference, cm / 4 (0 = unknown)
//   u8  year[count]     planting year − 1800 (0 = unknown)
//
// Street trees come first (the first streetCount records), then park trees ("Anlagenbäume").

export const TREE_GRID = { lon0: 13.08, lat0: 52.34, dlon: 0.02, dlat: 0.0125, nx: 34, ny: 28 } as const;
export const TREE_MAGIC = 0x3154424c; // 'LBT1' little-endian
const HEADER = 40;

/** Crown shape / seasonal behaviour. */
export const TreeGroup = {
  Deciduous: 0, // broadleaf, bare in winter
  Conifer: 1, // evergreen needles
  DeciduousConifer: 2, // larch, dawn redwood, swamp cypress: needles drop in autumn
  Evergreen: 3, // evergreen broadleaf (holly, cherry laurel, box)
  Unknown: 4,
} as const;
export type TreeGroup = (typeof TreeGroup)[keyof typeof TreeGroup];

/** One species entry: German name, botanical name, genus, TreeGroup. */
export type TreeSpecies = [de: string, bot: string, genus: string, group: TreeGroup];

export interface TreeIndex {
  generated: string; // ISO time of the build
  source: string;
  license: string;
  grid: typeof TREE_GRID;
  total: number;
  /** "ix_iy" → tree count, for every non-empty tile */
  tiles: Record<string, number>;
  species: TreeSpecies[];
}

export interface TreeRecord {
  lon: number; lat: number;
  species: number;
  height: number; // m, 0 = unknown
  crown: number; // m, 0 = unknown
  trunk: number; // circumference in cm, 0 = unknown
  year: number; // 0 = unknown
  street: boolean;
}

export interface TreeTile {
  lon0: number; lat0: number;
  count: number; streetCount: number;
  x: Uint16Array; y: Uint16Array; species: Uint16Array;
  height: Uint8Array; crown: Uint8Array; trunk: Uint8Array; year: Uint8Array;
}

export const tileKey = (ix: number, iy: number) => `${ix}_${iy}`;
export function tileOf(lon: number, lat: number): [number, number] {
  return [Math.floor((lon - TREE_GRID.lon0) / TREE_GRID.dlon), Math.floor((lat - TREE_GRID.lat0) / TREE_GRID.dlat)];
}
export const tileOrigin = (ix: number, iy: number): [number, number] =>
  [TREE_GRID.lon0 + ix * TREE_GRID.dlon, TREE_GRID.lat0 + iy * TREE_GRID.dlat];

const q16 = (f: number) => Math.max(0, Math.min(65535, Math.round(f * 65535)));
const u8 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** Encode one tile. Records must lie inside tile (ix, iy); street trees are moved to the front. */
export function encodeTile(ix: number, iy: number, records: TreeRecord[]): Uint8Array {
  const recs = [...records.filter((r) => r.street), ...records.filter((r) => !r.street)];
  const n = recs.length;
  const [lon0, lat0] = tileOrigin(ix, iy);
  const buf = new ArrayBuffer(HEADER + n * 10);
  const dv = new DataView(buf);
  dv.setUint32(0, TREE_MAGIC, true);
  dv.setUint32(4, n, true);
  dv.setUint32(8, records.filter((r) => r.street).length, true);
  dv.setFloat64(16, lon0, true);
  dv.setFloat64(24, lat0, true);
  const x = new Uint16Array(buf, HEADER, n), y = new Uint16Array(buf, HEADER + 2 * n, n), sp = new Uint16Array(buf, HEADER + 4 * n, n);
  const h = new Uint8Array(buf, HEADER + 6 * n, n), c = new Uint8Array(buf, HEADER + 7 * n, n);
  const t = new Uint8Array(buf, HEADER + 8 * n, n), yr = new Uint8Array(buf, HEADER + 9 * n, n);
  recs.forEach((r, i) => {
    x[i] = q16((r.lon - lon0) / TREE_GRID.dlon);
    y[i] = q16((r.lat - lat0) / TREE_GRID.dlat);
    sp[i] = r.species;
    h[i] = u8(r.height * 2);
    c[i] = u8(r.crown * 2);
    t[i] = r.trunk > 0 ? Math.max(1, u8(r.trunk / 4)) : 0;
    yr[i] = r.year > 1800 && r.year < 2056 ? r.year - 1800 : 0;
  });
  return new Uint8Array(buf);
}

/** Decode a tile (already gunzipped). Typed arrays are views on a copy, so the input can be reused. */
export function decodeTile(bytes: Uint8Array): TreeTile {
  const buf = bytes.slice().buffer; // own, aligned copy
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== TREE_MAGIC) throw new Error('not a tree tile');
  const n = dv.getUint32(4, true);
  if (buf.byteLength < HEADER + n * 10) throw new Error('truncated tree tile');
  return {
    count: n, streetCount: dv.getUint32(8, true), lon0: dv.getFloat64(16, true), lat0: dv.getFloat64(24, true),
    x: new Uint16Array(buf, HEADER, n), y: new Uint16Array(buf, HEADER + 2 * n, n), species: new Uint16Array(buf, HEADER + 4 * n, n),
    height: new Uint8Array(buf, HEADER + 6 * n, n), crown: new Uint8Array(buf, HEADER + 7 * n, n),
    trunk: new Uint8Array(buf, HEADER + 8 * n, n), year: new Uint8Array(buf, HEADER + 9 * n, n),
  };
}

/** Record i of a decoded tile, in real units. */
export function treeAt(t: TreeTile, i: number): TreeRecord {
  return {
    lon: t.lon0 + (t.x[i] / 65535) * TREE_GRID.dlon,
    lat: t.lat0 + (t.y[i] / 65535) * TREE_GRID.dlat,
    species: t.species[i], height: t.height[i] / 2, crown: t.crown[i] / 2, trunk: t.trunk[i] * 4,
    year: t.year[i] ? 1800 + t.year[i] : 0, street: i < t.streetCount,
  };
}

// ---------- species groups ----------
const CONIFERS = new Set(['Abies', 'Picea', 'Pinus', 'Pseudotsuga', 'Taxus', 'Thuja', 'Chamaecyparis', 'Juniperus', 'Tsuga',
  'Cedrus', 'Sequoiadendron', 'Sequoia', 'Cupressus', 'Cupressocyparis', 'xCupressocyparis', 'Thujopsis', 'Calocedrus', 'Cryptomeria',
  'Araucaria', 'Platycladus', 'Sciadopitys', 'Torreya', 'Cephalotaxus', 'Microbiota']);
const DECIDUOUS_CONIFERS = new Set(['Larix', 'Metasequoia', 'Taxodium', 'Pseudolarix', 'Glyptostrobus']);
const EVERGREEN_BROADLEAF = new Set(['Ilex', 'Buxus', 'Prunus laurocerasus', 'Magnolia grandiflora', 'Quercus ilex', 'Mahonia', 'Rhododendron', 'Hedera']);

/** Crown group from the genus, the botanical name and the source's "art_gruppe" (Laubbäume / Nadelbäume / …). */
export function speciesGroup(genus: string, botanical: string, artGruppe: string): TreeGroup {
  const g = genus.trim().replace(/^[x×]\s+/i, '');
  const bot = botanical.trim();
  if (DECIDUOUS_CONIFERS.has(g)) return TreeGroup.DeciduousConifer;
  if (CONIFERS.has(g)) return TreeGroup.Conifer;
  if (EVERGREEN_BROADLEAF.has(g) || [...EVERGREEN_BROADLEAF].some((s) => s.includes(' ') && bot.startsWith(s))) return TreeGroup.Evergreen;
  if (/nadel/i.test(artGruppe)) return TreeGroup.Conifer;
  if (/laub|obst|strauch/i.test(artGruppe) || g) return TreeGroup.Deciduous;
  return TreeGroup.Unknown;
}

// ---------- EPSG:25833 (ETRS89 / UTM zone 33N, GRS80) → EPSG:4326 ----------
// Krüger series to n³ (Karney 2011), well under a millimetre inside the zone.
const A_GRS80 = 6378137;
const F_GRS80 = 1 / 298.257222101;
const K0 = 0.9996;
const LON0 = (15 * Math.PI) / 180;
const N = F_GRS80 / (2 - F_GRS80);
const A = (A_GRS80 / (1 + N)) * (1 + (N * N) / 4 + (N ** 4) / 64);
const BETA = [N / 2 - (2 * N * N) / 3 + (37 * N ** 3) / 96, (N * N) / 48 + (N ** 3) / 15, (17 * N ** 3) / 480];
const DELTA = [2 * N - (2 * N * N) / 3 - 2 * N ** 3, (7 * N * N) / 3 - (8 * N ** 3) / 5, (56 * N ** 3) / 15];
const ALPHA = [N / 2 - (2 * N * N) / 3 + (5 * N ** 3) / 16, (13 * N * N) / 48 - (3 * N ** 3) / 5, (61 * N ** 3) / 240];
const E2 = 2 * F_GRS80 - F_GRS80 * F_GRS80;

/** UTM 33N easting/northing (m) → [lon, lat] in degrees. */
export function utm33ToLonLat(easting: number, northing: number): [number, number] {
  const xi = northing / (K0 * A);
  const eta = (easting - 500_000) / (K0 * A);
  let xi1 = xi, eta1 = eta;
  for (let j = 1; j <= 3; j++) {
    xi1 -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta1 -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += DELTA[j - 1] * Math.sin(2 * j * chi);
  const lam = LON0 + Math.atan2(Math.sinh(eta1), Math.cos(xi1));
  return [(lam * 180) / Math.PI, (phi * 180) / Math.PI];
}

/** [lon, lat] → UTM 33N [easting, northing] (for tests and round trips). */
export function lonLatToUtm33(lon: number, lat: number): [number, number] {
  const phi = (lat * Math.PI) / 180, lam = (lon * Math.PI) / 180 - LON0;
  const e = Math.sqrt(E2);
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi1 = Math.atan2(t, Math.cos(lam));
  const eta1 = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let xi = xi1, eta = eta1;
  for (let j = 1; j <= 3; j++) {
    xi += ALPHA[j - 1] * Math.sin(2 * j * xi1) * Math.cosh(2 * j * eta1);
    eta += ALPHA[j - 1] * Math.cos(2 * j * xi1) * Math.sinh(2 * j * eta1);
  }
  return [500_000 + K0 * A * eta, K0 * A * xi];
}
