// Builds the small static-data fixtures the e2e suite serves under /data/ (tests/fixtures/data/), from the full build
// data in data/ (npm run build-trees, npm run build-gtfs). Run once after recording the /api fixtures:
//
//   node tests/e2e/make-data-fixtures.mjs
//
// - trees: the tiles around the test scenes (Mitte) and an index.json listing only those
// - transit-index.json.gz: the trips running within ±45 min of the frozen clock (tests/fixtures/clock.json) that touch
//   the centre, with only the stops, shapes, patterns and profiles they use
// - the recorded /api answers (tests/fixtures/api/*.json, from E2E_RECORD=1) trimmed to the test area: food places,
//   bike stations, scooters and live vehicles inside it, realtime predictions only for the trips in the index above
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.join(repo, 'tests/fixtures/data');
const clock = JSON.parse(fs.readFileSync(path.join(repo, 'tests/fixtures/clock.json'), 'utf8'));
const NOW = Date.parse(clock.time) / 1000;

// ------------------------------------------------------------------------------------------------ trees
{
  const src = path.join(repo, 'data/trees');
  const index = JSON.parse(fs.readFileSync(path.join(src, 'index.json'), 'utf8'));
  const g = index.grid ?? { lon0: 13.08, lat0: 52.34, dlon: 0.02, dlat: 0.0125 };
  // the test scenes look at Mitte / Tiergarten east: keep a 5 × 4 block of tiles around 13.395, 52.515
  const cx = Math.floor((13.395 - g.lon0) / g.dlon), cy = Math.floor((52.515 - g.lat0) / g.dlat);
  const keep = new Set();
  for (let x = cx - 2; x <= cx + 2; x++) for (let y = cy - 1; y <= cy + 2; y++) keep.add(`${x}_${y}`);
  fs.rmSync(path.join(out, 'trees'), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'trees'), { recursive: true });
  const tiles = {};
  let bytes = 0;
  for (const k of Object.keys(index.tiles)) if (keep.has(k)) {
    tiles[k] = index.tiles[k];
    fs.copyFileSync(path.join(src, `${k}.bin.gz`), path.join(out, 'trees', `${k}.bin.gz`));
    bytes += fs.statSync(path.join(src, `${k}.bin.gz`)).size;
  }
  fs.writeFileSync(path.join(out, 'trees/index.json'), JSON.stringify({ ...index, tiles }));
  console.log(`trees: ${Object.keys(tiles).length} tiles, ${(bytes / 1024).toFixed(0)} KB`);
}

// ------------------------------------------------------------------------------------------------ transit
{
  const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(repo, 'data/transit-index.json.gz'))));
  // service day of the frozen clock (Berlin), as shared/transit-engine.ts counts it: days since feedStart
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(NOW * 1000)).replaceAll('-', '');
  const day = Math.round((Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) - Date.UTC(+j.feedStart.slice(0, 4), +j.feedStart.slice(4, 6) - 1, +j.feedStart.slice(6, 8))) / 864e5);
  const runs = (v) => { const b = Buffer.from(j.services[v], 'base64'); return !!(b[day >> 3] & (1 << (day & 7))); };
  // seconds since local midnight (no DST change on the frozen day)
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(NOW * 1000)).split(':').map(Number);
  const sec = hm[0] * 3600 + hm[1] * 60 + hm[2];
  const BOX = [13.36, 52.505, 13.43, 52.53];
  const inBox = (s) => s.lon >= BOX[0] && s.lon <= BOX[2] && s.lat >= BOX[1] && s.lat <= BOX[3];
  const keepTrips = [];
  for (let i = 0; i < j.trips.id.length; i++) {
    if (!runs(j.trips.v[i])) continue;
    const prof = j.profiles[j.trips.f[i]], t0 = j.trips.t0[i], t1 = t0 + prof[prof.length - 2];
    if (t1 < sec - 2700 || t0 > sec + 2700) continue;
    const pat = j.patterns[j.trips.p[i]];
    if (!pat.st.some((s) => inBox(j.stops[s]))) continue;
    keepTrips.push(i);
  }
  const remap = (used) => { const m = new Map(); [...used].sort((a, b) => a - b).forEach((v, k) => m.set(v, k)); return m; };
  const pats = remap(new Set(keepTrips.map((i) => j.trips.p[i])));
  const profs = remap(new Set(keepTrips.map((i) => j.trips.f[i])));
  const servs = remap(new Set(keepTrips.map((i) => j.trips.v[i])));
  const routes = remap(new Set([...pats.keys()].map((p) => j.patterns[p].r)));
  const shapes = remap(new Set([...pats.keys()].map((p) => j.patterns[p].s).filter((s) => s >= 0)));
  const stops = remap(new Set([...pats.keys()].flatMap((p) => j.patterns[p].st)));
  const pick = (m, arr) => [...m.keys()].map((k) => arr[k]);
  const idx = {
    ...j,
    routes: pick(routes, j.routes),
    stops: pick(stops, j.stops),
    shapes: pick(shapes, j.shapes),
    patterns: pick(pats, j.patterns).map((p) => ({ ...p, r: routes.get(p.r), s: p.s >= 0 ? shapes.get(p.s) : -1, st: p.st.map((s) => stops.get(s)) })),
    profiles: pick(profs, j.profiles),
    services: pick(servs, j.services),
    trips: {
      id: keepTrips.map((i) => j.trips.id[i]), p: keepTrips.map((i) => pats.get(j.trips.p[i])), f: keepTrips.map((i) => profs.get(j.trips.f[i])),
      v: keepTrips.map((i) => servs.get(j.trips.v[i])), t0: keepTrips.map((i) => j.trips.t0[i]),
    },
  };
  const gz = zlib.gzipSync(JSON.stringify(idx), { level: 9 });
  fs.writeFileSync(path.join(out, 'transit-index.json.gz'), gz);
  console.log(`transit: ${keepTrips.length} trips, ${idx.routes.length} routes, ${idx.stops.length} stops, ${(gz.length / 1024).toFixed(0)} KB (day ${ymd}, ${sec} s)`);
}

// ------------------------------------------------------------------------------------------------ /api answers
{
  const dir = path.join(repo, 'tests/fixtures/api');
  const [W, S, E, N] = [13.34, 52.495, 13.45, 52.54];
  const inside = (lon, lat) => lon >= W && lon <= E && lat >= S && lat <= N;
  const idx = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(out, 'transit-index.json.gz'))));
  const trips = new Set(idx.trips.id);
  const trim = {
    'feeds__osm-food.json': (d) => {
      const places = d.places.filter((p) => inside(p[0], p[1]));
      const map = new Map();
      for (const p of places) if (p[4] >= 0 && !map.has(p[4])) map.set(p[4], map.size);
      const keep = [...map.keys()];
      return { ...d, places: places.map((p) => (p[4] >= 0 ? [...p.slice(0, 4), map.get(p[4]), ...p.slice(5)] : p)), oh: keep.map((k) => d.oh[k]), hours: { ...d.hours, iv: keep.map((k) => d.hours.iv[k]) } };
    },
    'bikes.json': (d) => ({ ...d, stations: d.stations.filter((s) => inside(s[0], s[1])), free: d.free.filter((s) => inside(s[0], s[1])) }),
    'feeds__dott-scooters.json': (d) => ({ ...d, scooters: d.scooters.filter((s) => inside(s[0], s[1])) }),
    'feeds__callabike.json': (d) => d,
    'feeds__bvg-radar.json': (d) => ({ ...d, v: d.v.filter((v) => inside(v[3], v[4])) }),
    'feeds__viz-roadworks.json': (d) => ({ ...d, events: d.events.filter((e) => !Array.isArray(e.point) || inside(e.point[0], e.point[1])) }),
  };
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const file = path.join(dir, f), rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (rec.json === undefined && rec.body && /json/.test(rec.type ?? '')) { rec.json = JSON.parse(Buffer.from(rec.body, 'base64').toString('utf8')); delete rec.body; }
    if (rec.json === undefined) continue;
    const before = fs.statSync(file).size;
    if (f === 'transit__rt.json' && rec.json.rt) rec.json.rt.trips = rec.json.rt.trips.filter(([k]) => trips.has(k.split('|')[0]));
    else if (trim[f] && rec.json.data) rec.json.data = trim[f](rec.json.data);
    fs.writeFileSync(file, JSON.stringify(rec));
    const after = fs.statSync(file).size;
    if (after < before * 0.9) console.log(`api/${f}: ${(before / 1024).toFixed(0)} → ${(after / 1024).toFixed(0)} KB`);
  }
}
