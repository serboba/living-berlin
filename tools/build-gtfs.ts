// Build the compact transit index from VBB's static GTFS.
//
//   tsx tools/build-gtfs.ts [--zip path/to/GTFS.zip] [--out data/transit-index.json.gz]
//
// Without --zip the feed is downloaded (about 90 MB). Memory-conscious: stop_times.txt (450 MB) and
// shapes.txt (190 MB) are streamed, and only trips that stop inside Berlin are kept.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import unzipper from 'unzipper';
import { inBerlin, toXY } from '../shared/geo.ts';
import { modeOf, MODE_COLORS, type TransitIndex } from '../shared/transit.ts';

export const GTFS_URL = 'https://unternehmen.vbb.de/fileadmin/user_upload/VBB/Dokumente/API-Datensaetze/gtfs-mastscharf/GTFS.zip';
export const USER_AGENT = 'living-berlin/0.1 (+https://github.com/serboba/berlin-experimental)';

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  while (i <= n) {
    if (line[i] === '"') {
      let s = '';
      i++;
      while (i < n) {
        if (line[i] === '"') {
          if (line[i + 1] === '"') { s += '"'; i += 2; continue; }
          i++;
          break;
        }
        s += line[i++];
      }
      out.push(s);
      i++; // skip comma
    } else {
      let j = line.indexOf(',', i);
      if (j < 0) j = n;
      out.push(line.slice(i, j));
      i = j + 1;
    }
  }
  return out;
}

async function* rows(dir: unzipper.CentralDirectory, name: string): AsyncGenerator<Record<string, string>> {
  const entry = dir.files.find((f) => f.path === name);
  if (!entry) throw new Error(`${name} missing from GTFS zip`);
  const rl = readline.createInterface({ input: entry.stream(), crlfDelay: Infinity });
  let header: string[] | null = null;
  for await (const raw of rl) {
    const line = raw.replace(/^﻿/, '');
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (!header) { header = cols; continue; }
    const r: Record<string, string> = {};
    for (let k = 0; k < header.length; k++) r[header[k]] = cols[k] ?? '';
    yield r;
  }
}

function hms(s: string): number {
  const [h, m, sec] = s.split(':').map(Number);
  return h * 3600 + m * 60 + sec;
}

function ymdToDays(ymd: string): number {
  return Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / 86_400_000;
}

/** Douglas–Peucker on local metres; returns kept indices. */
function simplify(xy: [number, number][], tol: number): number[] {
  const keep = new Uint8Array(xy.length);
  keep[0] = keep[xy.length - 1] = 1;
  const stack: [number, number][] = [[0, xy.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = xy[a];
    const [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1, bestD = tol;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < keep.length; i++) if (keep[i]) out.push(i);
  return out;
}

export async function download(dest: string): Promise<void> {
  const res = await fetch(GTFS_URL, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok || !res.body) throw new Error(`GTFS download failed: HTTP ${res.status}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(dest + '.part'));
  fs.renameSync(dest + '.part', dest);
}

export async function buildIndex(zipPath: string): Promise<TransitIndex> {
  const log = (...a: unknown[]) => console.log('[gtfs]', ...a);
  const dir = await unzipper.Open.file(zipPath);

  // Stops
  const stopById = new Map<string, { name: string; lon: number; lat: number; berlin: boolean }>();
  for await (const r of rows(dir, 'stops.txt')) {
    const lon = +r.stop_lon, lat = +r.stop_lat;
    stopById.set(r.stop_id, { name: r.stop_name, lon, lat, berlin: inBerlin(lon, lat) });
  }
  log('stops', stopById.size);

  // Routes
  const routeById = new Map<string, { name: string; type: number; color: string }>();
  for await (const r of rows(dir, 'routes.txt')) {
    routeById.set(r.route_id, { name: r.route_short_name || r.route_long_name, type: +r.route_type, color: r.route_color });
  }

  // Trips
  const tripInfo = new Map<string, { route: string; service: string; shape: string; headsign: string }>();
  for await (const r of rows(dir, 'trips.txt')) {
    tripInfo.set(r.trip_id, { route: r.route_id, service: r.service_id, shape: r.shape_id, headsign: r.trip_headsign });
  }
  log('trips', tripInfo.size);

  // Interned outputs
  const routes: TransitIndex['routes'] = [];
  const routeIdx = new Map<string, number>();
  const stops: TransitIndex['stops'] = [];
  const stopIdx = new Map<string, number>();
  const shapeKeys: string[] = [];
  const shapeIdx = new Map<string, number>();
  const patternsRaw: { r: number; shapeId: string; h: string; st: number[] }[] = [];
  const patternIdx = new Map<string, number>();
  const profiles: number[][] = [];
  const profileIdx = new Map<string, number>();
  const serviceIds: string[] = [];
  const serviceIdx = new Map<string, number>();
  const trips: TransitIndex['trips'] = { id: [], p: [], f: [], v: [], t0: [] };

  const intern = <T>(m: Map<string, number>, key: string, make: () => T, arr: T[]): number => {
    let i = m.get(key);
    if (i === undefined) { i = arr.length; arr.push(make()); m.set(key, i); }
    return i;
  };

  let cur: string | null = null;
  let buf: { stop: string; arr: number; dep: number }[] = [];
  let kept = 0, dropped = 0;
  const flush = () => {
    if (!cur) return;
    const info = tripInfo.get(cur);
    const touches = buf.some((b) => stopById.get(b.stop)?.berlin);
    if (!info || buf.length < 2 || !touches) { dropped++; return; }
    const route = routeById.get(info.route);
    if (!route) { dropped++; return; }
    kept++;
    const r = intern(routeIdx, info.route, () => {
      const mode = modeOf(route.type);
      return { id: info.route, name: route.name, type: route.type, mode, color: route.color ? '#' + route.color : MODE_COLORS[mode] };
    }, routes);
    const st = buf.map((b) => intern(stopIdx, b.stop, () => {
      const s = stopById.get(b.stop)!;
      return { name: s.name, lon: +s.lon.toFixed(6), lat: +s.lat.toFixed(6) };
    }, stops));
    const pkey = `${r}|${info.shape}|${info.headsign}|${st.join(',')}`;
    const p = intern(patternIdx, pkey, () => ({ r, shapeId: info.shape, h: info.headsign, st }), patternsRaw);
    const t0 = buf[0].dep;
    const prof = buf.flatMap((b) => [b.arr - t0, b.dep - t0]);
    const f = intern(profileIdx, prof.join(','), () => prof, profiles);
    const v = intern(serviceIdx, info.service, () => info.service, serviceIds);
    trips.id.push(cur); trips.p.push(p); trips.f.push(f); trips.v.push(v); trips.t0.push(t0);
  };

  // stop_times.txt is grouped by trip_id with consecutive stop_sequence (checked on the Dec 2026 feed); sort defensively per trip.
  for await (const r of rows(dir, 'stop_times.txt')) {
    if (r.trip_id !== cur) {
      flush();
      cur = r.trip_id;
      buf = [];
    }
    buf.push({ stop: r.stop_id, arr: hms(r.arrival_time || r.departure_time), dep: hms(r.departure_time || r.arrival_time) });
  }
  flush();
  log('trips kept', kept, 'dropped', dropped, 'patterns', patternsRaw.length, 'profiles', profiles.length);

  // Shapes: only those used by kept patterns.
  const wantShapes = new Set(patternsRaw.map((p) => p.shapeId).filter(Boolean));
  // Flat [seq, lon, lat, seq, lon, lat, ...] per shape keeps memory low (millions of points).
  const shapeFlat = new Map<string, number[]>();
  for await (const r of rows(dir, 'shapes.txt')) {
    if (!wantShapes.has(r.shape_id)) continue;
    let a = shapeFlat.get(r.shape_id);
    if (!a) shapeFlat.set(r.shape_id, (a = []));
    a.push(+r.shape_pt_sequence, +r.shape_pt_lon, +r.shape_pt_lat);
  }
  const shapesOf = (id: string) => {
    const f = shapeFlat.get(id);
    if (!f) return undefined;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < f.length; i += 3) pts.push([f[i], f[i + 1], f[i + 2]]);
    shapeFlat.delete(id);
    return pts;
  };
  log('shapes', shapeFlat.size);

  const shapes: TransitIndex['shapes'] = [];
  const shapeXY = new Map<number, [number, number][]>();
  const shapeDist = new Map<number, number[]>();
  for (const id of wantShapes) {
    const pts = shapesOf(id);
    if (!pts || pts.length < 2) continue;
    pts.sort((a, b) => a[0] - b[0]);
    const xyAll = pts.map((p) => toXY(p[1], p[2]));
    const keep = simplify(xyAll, 2);
    const xy = keep.map((i) => xyAll[i]);
    const c: number[] = [];
    const d: number[] = [];
    let acc = 0;
    keep.forEach((i, k) => {
      if (k > 0) acc += Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]);
      c.push(Math.round(pts[i][1] * 1e5), Math.round(pts[i][2] * 1e5));
      d.push(Math.round(acc));
    });
    const si = shapes.length;
    shapes.push({ c, d });
    shapeIdx.set(id, si);
    shapeKeys.push(id);
    shapeXY.set(si, xy);
    shapeDist.set(si, d);
  }

  // Patterns: project each stop onto the shape, moving forward only.
  let badProj = 0;
  const patterns: TransitIndex['patterns'] = patternsRaw.map((pr) => {
    const si = shapeIdx.get(pr.shapeId) ?? -1;
    const stopXY = pr.st.map((s) => toXY(stops[s].lon, stops[s].lat));
    if (si < 0) {
      // straight lines between stops
      let acc = 0;
      const d = stopXY.map((p, k) => (k ? (acc += Math.hypot(p[0] - stopXY[k - 1][0], p[1] - stopXY[k - 1][1])) : 0));
      return { r: pr.r, s: -1, h: pr.h, st: pr.st, d: d.map(Math.round) };
    }
    const xy = shapeXY.get(si)!;
    const cum = shapeDist.get(si)!;
    let seg = 0;
    let prevD = 0;
    const d = stopXY.map(([px, py]) => {
      let bestD = Infinity, bestAlong = prevD, bestSeg = seg;
      for (let i = seg; i < xy.length - 1; i++) {
        const [ax, ay] = xy[i];
        const [bx, by] = xy[i + 1];
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        const along = cum[i] + t * (cum[i + 1] - cum[i]);
        if (dist < bestD) { bestD = dist; bestAlong = along; bestSeg = i; }
        // Once we have a close match, stop when we have moved well past it (avoids snapping to a later loop).
        if (bestD < 40 && along - bestAlong > 800) break;
      }
      if (bestD > 150) badProj++;
      seg = bestSeg;
      prevD = Math.max(prevD, bestAlong);
      return Math.round(prevD);
    });
    return { r: pr.r, s: si, h: pr.h, st: pr.st, d };
  });
  log('stop projections further than 150 m from shape', badProj);

  // Calendar → bitsets
  const cal = new Map<string, { days: number[]; start: string; end: string }>();
  for await (const r of rows(dir, 'calendar.txt')) {
    cal.set(r.service_id, {
      days: [r.monday, r.tuesday, r.wednesday, r.thursday, r.friday, r.saturday, r.sunday].map(Number),
      start: r.start_date,
      end: r.end_date,
    });
  }
  const exceptions = new Map<string, [string, number][]>();
  for await (const r of rows(dir, 'calendar_dates.txt')) {
    if (!serviceIdx.has(r.service_id)) continue;
    let a = exceptions.get(r.service_id);
    if (!a) exceptions.set(r.service_id, (a = []));
    a.push([r.date, +r.exception_type]);
  }
  let minDay = Infinity, maxDay = -Infinity;
  for (const sid of serviceIds) {
    const c = cal.get(sid);
    if (c) { minDay = Math.min(minDay, ymdToDays(c.start)); maxDay = Math.max(maxDay, ymdToDays(c.end)); }
    for (const [d] of exceptions.get(sid) ?? []) { minDay = Math.min(minDay, ymdToDays(d)); maxDay = Math.max(maxDay, ymdToDays(d)); }
  }
  const days = maxDay - minDay + 1;
  const feedStartDate = new Date(minDay * 86_400_000);
  const feedStart = feedStartDate.toISOString().slice(0, 10).replace(/-/g, '');
  const services = serviceIds.map((sid) => {
    const bits = new Uint8Array(Math.ceil(days / 8));
    const set = (i: number, on: boolean) => {
      if (i < 0 || i >= days) return;
      if (on) bits[i >> 3] |= 1 << (i & 7); else bits[i >> 3] &= ~(1 << (i & 7));
    };
    const c = cal.get(sid);
    if (c) {
      for (let day = ymdToDays(c.start); day <= ymdToDays(c.end); day++) {
        const dow = (new Date(day * 86_400_000).getUTCDay() + 6) % 7; // Monday = 0
        if (c.days[dow]) set(day - minDay, true);
      }
    }
    for (const [d, type] of exceptions.get(sid) ?? []) set(ymdToDays(d) - minDay, type === 1);
    return Buffer.from(bits).toString('base64');
  });
  log('services', services.length, 'days', days, 'from', feedStart);

  return {
    version: 1,
    generated: new Date().toISOString(),
    source: GTFS_URL,
    feedStart,
    days,
    routes,
    stops,
    shapes,
    patterns,
    profiles,
    services,
    trips,
  };
}

export async function writeIndex(index: TransitIndex, out: string): Promise<void> {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const gz = zlib.gzipSync(JSON.stringify(index), { level: 6 });
  fs.writeFileSync(out + '.part', gz);
  fs.renameSync(out + '.part', out);
}

async function main() {
  const args = process.argv.slice(2);
  const get = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const dataDir = process.env.DATA_DIR || 'data';
  const out = get('--out') || path.join(dataDir, 'transit-index.json.gz');
  let zip = get('--zip');
  if (!zip) {
    zip = path.join(dataDir, 'cache', 'GTFS.zip');
    console.log('[gtfs] downloading', GTFS_URL);
    await download(zip);
  }
  const t = Date.now();
  const index = await buildIndex(zip);
  await writeIndex(index, out);
  console.log('[gtfs] wrote', out, (fs.statSync(out).size / 1e6).toFixed(1), 'MB in', ((Date.now() - t) / 1000).toFixed(0), 's');
  if (!get('--zip') && !args.includes('--keep-zip')) fs.rmSync(zip, { force: true });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build-gtfs.ts')) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
