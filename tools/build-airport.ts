// Runway markings and airfield lights for BER (Flughafen Berlin Brandenburg), from the real OSM runway centrelines.
//
//   tsx tools/build-airport.ts [--out web/src/assets/airport-ber.json] [--cache data/far-buildings-cache]
//
// Reads the OpenFreeMap z12 tiles over BER (4 tiles, cached), takes the `aeroway` runway lines that carry a ref
// (06L/24R, 06R/24L), stitches their tile pieces (and collinear ref-less runway pieces) into one centreline each, and lays the standard ICAO marking and
// lighting pattern along it: threshold "piano keys", aiming-point blocks, a dashed centreline, designators, edge
// lights every 60 m, green threshold / red end lights and a 900 m approach-light line with crossbars. Pavement,
// taxiways and aprons come straight from the vector tiles (map/airport.ts). Output: a small GeoJSON (~60 KB) that is
// bundled into the app. Data © OpenStreetMap contributors (ODbL).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { clipRing, decodeMvtLayer } from '../shared/far-buildings.ts';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental; airport build, cached)';
const BBOX = { west: 13.44, south: 52.34, east: 13.58, north: 52.40 };
const Z = 12;

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

// local metres around BER
const LAT0 = 52.366, LON0 = 13.503;
const KX = Math.cos((LAT0 * Math.PI) / 180) * 111_320, KY = 110_574;
type P = [number, number];
const toLL = ([x, y]: P): P => [+(LON0 + x / KX).toFixed(7), +(LAT0 + y / KY).toFixed(7)];

/** Painted runway half-width (m): markings sit inside 45 m, the pavement (shoulders) is drawn 60 m wide. */
const HALF = 22.5;

export interface Runway { ref: string; a: P; b: P } // centreline ends in local metres, a = first designator's end

/** Markings and lights for one runway, as GeoJSON features (lon/lat). */
export function runwayFeatures(r: Runway) {
  const feats: object[] = [];
  const len = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]);
  const ux = (r.b[0] - r.a[0]) / len, uy = (r.b[1] - r.a[1]) / len; // along, a → b
  const nx = -uy, ny = ux; // left normal
  const at = (s: number, o = 0): P => [r.a[0] + ux * s + nx * o, r.a[1] + uy * s + ny * o];
  const line = (kind: string, pts: P[], props: object = {}) =>
    feats.push({ type: 'Feature', properties: { kind, ...props }, geometry: { type: 'LineString', coordinates: pts.map(toLL) } });
  const point = (kind: string, p: P, props: object = {}) =>
    feats.push({ type: 'Feature', properties: { kind, ...props }, geometry: { type: 'Point', coordinates: toLL(p) } });
  const refs = r.ref.split('/');
  const bearingA = ((Math.atan2(ux, uy) * 180) / Math.PI + 360) % 360; // landing direction at end a
  // both ends: s = distance from the threshold into the runway, dir = +1 from a, -1 from b
  for (const [end, s0, dir, ref, brg] of [['a', 0, 1, refs[0], bearingA], ['b', len, -1, refs[1] ?? '', (bearingA + 180) % 360]] as const) {
    const S = (d: number) => s0 + dir * d;
    // threshold piano keys: 6 stripes each side of the centreline, 30 m long, 6 m in from the threshold
    for (const side of [-1, 1]) for (let k = 0; k < 6; k++) {
      const o = side * (3 + k * 3.2);
      line('key', [at(S(6), o), at(S(36), o)]);
    }
    // aiming point blocks at 400 m, touchdown zone pairs at 150 / 300 / 550 / 700 m
    for (const side of [-1, 1]) {
      line('aim', [at(S(400), side * 9), at(S(460), side * 9)]);
      for (const d of [150, 300, 550, 700]) line('tdz', [at(S(d), side * 9), at(S(d + 22), side * 9)]);
    }
    // designator ("06L"), read by a plane landing here: rotated to the landing bearing
    if (ref) point('designator', at(S(70)), { ref, rot: Math.round(brg) });
    // threshold lights (green) across the end, end lights (red) seen from the other end, 1 m outside
    for (let o = -HALF; o <= HALF + 0.1; o += 4.5) {
      point('threshold-light', at(S(-1), o), { end });
    }
    // approach lights: centre row every 30 m out to 900 m, crossbar at 300 m
    for (let d = 30; d <= 900; d += 30) point('approach-light', at(S(-d)), { d });
    for (let o = -15; o <= 15.1; o += 3) if (o) point('approach-light', at(S(-300), o), { d: 300 });
  }
  // centreline dashes (30 m stripe, 20 m gap) between the designators
  line('centre', [at(110), at(len - 110)]);
  line('edge', [at(0, HALF), at(len, HALF)]);
  line('edge', [at(0, -HALF), at(len, -HALF)]);
  // edge lights every 60 m, 2 m outside the painted edge
  for (let s = 0; s <= len; s += 60) for (const side of [-1, 1]) point('edge-light', at(s, side * (HALF + 2)));
  return feats;
}

async function main() {
  const OUT = arg('out', 'web/src/assets/airport-ber.json');
  const CACHE = arg('cache', 'data/far-buildings-cache');
  const tj = JSON.parse(await (await fetch(TILEJSON, { headers: { 'user-agent': USER_AGENT } })).text()) as { tiles: string[] };
  const template = tj.tiles[0];
  const version = template.match(/planet\/([^/]+)\//)?.[1] ?? 'unknown';
  const n = 2 ** Z;
  const lon2x = (lon: number) => ((lon + 180) / 360) * n;
  const lat2y = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n; };
  const x2lon = (x: number) => (x / n) * 360 - 180;
  const y2lat = (y: number) => { const m = Math.PI - (2 * Math.PI * y) / n; return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(m) - Math.exp(-m))); };
  const dir = path.join(CACHE, version, String(Z));
  fs.mkdirSync(dir, { recursive: true });
  const pieces = new Map<string, P[]>(); // ref → all centreline points (metres)
  for (let ty = Math.floor(lat2y(BBOX.north)); ty <= Math.floor(lat2y(BBOX.south)); ty++) {
    for (let tx = Math.floor(lon2x(BBOX.west)); tx <= Math.floor(lon2x(BBOX.east)); tx++) {
      const file = path.join(dir, `${tx}_${ty}.pbf`);
      if (!fs.existsSync(file)) {
        const r = await fetch(template.replace('{z}', String(Z)).replace('{x}', String(tx)).replace('{y}', String(ty)), { headers: { 'user-agent': USER_AGENT } });
        if (!r.ok) throw new Error(`tile ${tx}/${ty}: HTTP ${r.status}`);
        fs.writeFileSync(file, new Uint8Array(await r.arrayBuffer()));
        await new Promise((res) => setTimeout(res, 200));
      }
      let bytes = new Uint8Array(fs.readFileSync(file));
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = new Uint8Array(zlib.gunzipSync(bytes));
      const layer = decodeMvtLayer(bytes, 'aeroway', [2]);
      if (!layer) continue;
      const E = layer.extent;
      const lonA = x2lon(tx), lonB = x2lon(tx + 1), latA = y2lat(ty), latB = y2lat(ty + 1);
      for (const f of layer.features) {
        if (f.props.class !== 'runway') continue;
        for (const ln of f.rings) {
          // keep only the in-tile part (a line clipped as a degenerate ring keeps its in-tile points)
          for (const [px, py] of clipRing([...ln, ...ln.slice().reverse()], 0, 0, E, E)) {
            const lon = lonA + ((lonB - lonA) * px) / E, lat = latA + ((latB - latA) * py) / E;
            const ref = f.props.ref ? String(f.props.ref) : '';
            (pieces.get(ref) ?? pieces.set(ref, []).get(ref)!).push([(lon - LON0) * KX, (lat - LAT0) * KY]);
          }
        }
      }
    }
  }
  const features: object[] = [];
  const runways: Runway[] = [];
  const loose = pieces.get('') ?? []; // runway pieces without a ref (e.g. the ends of 06L/24R), joined below
  for (const [ref, pts0] of pieces) {
    if (!ref) continue;
    // add collinear ref-less pieces (≤ 15 m off the line, ≤ 800 m beyond an end)
    let pts = pts0;
    {
      let [p, q] = [pts0[0], pts0[0]], d0 = -1;
      for (const a of pts0) for (const b of pts0) { const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; if (d > d0) { d0 = d; [p, q] = [a, b]; } }
      const L = Math.sqrt(d0), ux = (q[0] - p[0]) / L, uy = (q[1] - p[1]) / L;
      pts = pts0.concat(loose.filter((c) => {
        const s = (c[0] - p[0]) * ux + (c[1] - p[1]) * uy, off = Math.abs((c[0] - p[0]) * -uy + (c[1] - p[1]) * ux);
        return off < 15 && s > -800 && s < L + 800;
      }));
    }
    // runways are straight: the two points farthest apart are its ends
    let best: [P, P] = [pts[0], pts[0]], bd = -1;
    for (const p of pts) for (const q of pts) { const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2; if (d > bd) { bd = d; best = [p, q]; } }
    // end a is where the first designator lands: "06" lands heading ~060°, i.e. starts at the west end
    const [p, q] = best;
    const hdg = Number(ref.split('/')[0].replace(/\D/g, '')) * 10;
    const brg = ((Math.atan2(q[0] - p[0], q[1] - p[1]) * 180) / Math.PI + 360) % 360;
    const diff = Math.abs(((brg - hdg + 540) % 360) - 180);
    const rw: Runway = diff < 90 ? { ref, a: p, b: q } : { ref, a: q, b: p };
    runways.push(rw);
    features.push(...runwayFeatures(rw));
    console.log(`${ref}: ${Math.round(Math.sqrt(bd))} m, ${toLL(rw.a)} → ${toLL(rw.b)}`);
  }
  if (!runways.length) throw new Error('no runways found');
  const json = JSON.stringify({ type: 'FeatureCollection', attribution: '© OpenStreetMap contributors (ODbL)', tiles: version, features });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, json);
  console.log(`wrote ${OUT}: ${features.length} features, ${(json.length / 1e3).toFixed(0)} KB`);
}

if (process.argv[1]?.endsWith('build-airport.ts')) main().catch((e) => { console.error(e); process.exit(1); });
