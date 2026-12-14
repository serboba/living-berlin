// Vehicle position estimation (CLAUDE.md §4.1): timetable + GTFS-RT delays → interpolated position along the shape.

import { consistFor, consistLength, lineColor, lineKey, type TransitIndex, type TripDetail, type VehicleRow } from './transit.ts';
import { bearing, inBerlin } from './geo.ts';
import type { RTData } from './rt.ts';

const TZ = 'Europe/Berlin';
const ymdFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

/** YYYYMMDD of the Berlin calendar date for an epoch (ms). */
export function berlinYmd(ms: number): string {
  return ymdFmt.format(new Date(ms)).replace(/-/g, '');
}

function tzOffsetMs(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms));
  const g = (t: string) => +parts.find((p) => p.type === t)!.value;
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(ms / 1000) * 1000;
}

/** GTFS service-day reference: "noon minus 12 h" local time, as epoch seconds. Correct across DST changes. */
export function serviceDayBase(ymd: string): number {
  const noonUtc = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), 12);
  const noonLocal = noonUtc - tzOffsetMs(noonUtc);
  return Math.round(noonLocal / 1000) - 12 * 3600;
}

/** Base64 → bytes in any runtime (browser, Worker, Node). */
function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function addDays(ymd: string, n: number): string {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) + n * 86_400_000);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

function daysBetween(a: string, b: string): number {
  const t = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

/** Remove spikes from the shapes in place: VBB shapes detour to each stop's platform pole and back (the path
 *  reverses by > 120°), which makes vehicles twitch at stops and articulated trains fold up. A spike vertex is dropped
 *  together with its cumulative distance, so stop distances along the shape keep their meaning. Idempotent. */
export function despikeShapes(index: TransitIndex): number {
  let removed = 0;
  for (const sh of index.shapes) {
    let c = sh.c, d = sh.d;
    for (let pass = 0; pass < 8; pass++) {
      const n = c.length / 2;
      if (n < 3) break;
      const keep = new Uint8Array(n).fill(1);
      let drop = 0;
      let prev = 0; // last kept vertex
      for (let k = 1; k + 1 < n; k++) {
        const ax = (c[2 * k] - c[2 * prev]) * 0.61, ay = c[2 * k + 1] - c[2 * prev + 1];
        const bx = (c[2 * k + 2] - c[2 * k]) * 0.61, by = c[2 * k + 3] - c[2 * k + 1];
        const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
        if (la > 0 && lb > 0 && (ax * bx + ay * by) / (la * lb) < -0.5) { keep[k] = 0; drop++; } else prev = k;
      }
      if (!drop) break;
      const nc: number[] = [], nd: number[] = [];
      for (let k = 0; k < n; k++) if (keep[k]) { nc.push(c[2 * k], c[2 * k + 1]); nd.push(d[k]); }
      c = nc; d = nd; removed += drop;
    }
    if (c !== sh.c) { sh.c = c; sh.d = d; }
  }
  return removed;
}

export interface VehiclesSnapshot {
  t0: number; // epoch seconds of the first position
  t1: number; // epoch seconds of the second position
  vehicles: VehicleRow[];
  counts: Record<string, number>;
  withRealtime: number;
  /** Per vehicle (see trackOff): [d0, d1, n, n × (lon, lat, dist)] — the track under the train, for articulated drawing. */
  tracks?: Float64Array;
  trackOff?: Int32Array;
}

export class TransitEngine {
  private services: Uint8Array[];
  private tripEnd: Int32Array;
  private dayCache = new Map<string, Int32Array>();
  private shapeLon: Float64Array[];
  private shapeLat: Float64Array[];

  constructor(readonly index: TransitIndex) {
    this.services = index.services.map(fromBase64);
    const n = index.trips.id.length;
    this.tripEnd = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const prof = index.profiles[index.trips.f[i]];
      this.tripEnd[i] = index.trips.t0[i] + prof[prof.length - 2];
    }
    despikeShapes(index);
    this.shapeLon = index.shapes.map((s) => Float64Array.from({ length: s.c.length / 2 }, (_, k) => s.c[2 * k] / 1e5));
    this.shapeLat = index.shapes.map((s) => Float64Array.from({ length: s.c.length / 2 }, (_, k) => s.c[2 * k + 1] / 1e5));
  }

  /** Trip indices running on a service day. */
  tripsOn(ymd: string): Int32Array {
    let a = this.dayCache.get(ymd);
    if (a) return a;
    const day = daysBetween(this.index.feedStart, ymd);
    const out: number[] = [];
    if (day >= 0 && day < this.index.days) {
      const active = this.services.map((bits) => (bits[day >> 3] >> (day & 7)) & 1);
      const v = this.index.trips.v;
      for (let i = 0; i < v.length; i++) if (active[v[i]]) out.push(i);
    }
    a = Int32Array.from(out);
    if (this.dayCache.size > 4) this.dayCache.delete(this.dayCache.keys().next().value!);
    this.dayCache.set(ymd, a);
    return a;
  }

  /** Point at `dist` metres along pattern p: lon, lat, bearing. */
  private pointAt(p: number, dist: number): [number, number, number] {
    const pat = this.index.patterns[p];
    if (pat.s < 0) {
      // straight lines between stops
      const d = pat.d;
      let k = 0;
      while (k < d.length - 2 && d[k + 1] < dist) k++;
      const a = this.index.stops[pat.st[k]], b = this.index.stops[pat.st[k + 1]];
      const f = d[k + 1] > d[k] ? Math.min(1, Math.max(0, (dist - d[k]) / (d[k + 1] - d[k]))) : 0;
      return [a.lon + f * (b.lon - a.lon), a.lat + f * (b.lat - a.lat), bearing(a.lon, a.lat, b.lon, b.lat)];
    }
    const cum = this.index.shapes[pat.s].d;
    const lon = this.shapeLon[pat.s], lat = this.shapeLat[pat.s];
    let lo = 0, hi = cum.length - 1;
    if (dist <= 0) hi = 1;
    else if (dist >= cum[hi]) lo = hi - 1;
    else {
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (cum[m] <= dist) lo = m; else hi = m;
      }
    }
    const seg = cum[hi] - cum[lo];
    const f = seg > 0 ? Math.min(1, Math.max(0, (dist - cum[lo]) / seg)) : 0;
    return [lon[lo] + f * (lon[hi] - lon[lo]), lat[lo] + f * (lat[hi] - lat[lo]), bearing(lon[lo], lat[lo], lon[hi], lat[hi])];
  }

  /** Track polyline of pattern p between distances a < b, as [lon, lat, dist, ...] (dist relative to a). */
  private trackBetween(p: number, a: number, b: number, out: number[]) {
    const pat = this.index.patterns[p];
    const start = out.length;
    const push = (lon: number, lat: number, d: number) => { out.push(+lon.toFixed(6), +lat.toFixed(6), +(d - a).toFixed(1)); };
    const pa = this.pointAt(p, a);
    push(pa[0], pa[1], a);
    if (pat.s < 0) {
      const d = pat.d;
      for (let k = 0; k < d.length; k++) if (d[k] > a && d[k] < b) { const st = this.index.stops[pat.st[k]]; push(st.lon, st.lat, d[k]); }
    } else {
      const cum = this.index.shapes[pat.s].d;
      const lon = this.shapeLon[pat.s], lat = this.shapeLat[pat.s];
      let lo = 0, hi = cum.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] <= a) lo = m + 1; else hi = m; }
      for (let k = lo; k < cum.length && cum[k] < b; k++) push(lon[k], lat[k], cum[k]);
    }
    const pb = this.pointAt(p, b);
    push(pb[0], pb[1], b);
    return (out.length - start) / 3;
  }

  /**
   * Adjusted absolute arrival/departure times for one trip instance, with GTFS-RT applied.
   * The latest known delay is propagated forward to stops without a prediction; times are kept monotonic.
   */
  times(i: number, base: number, rt: RTData['trips'] extends Map<string, infer V> ? V | undefined : never) {
    const prof = this.index.profiles[this.index.trips.f[i]];
    const t0 = base + this.index.trips.t0[i];
    const n = prof.length / 2;
    const arr = new Float64Array(n), dep = new Float64Array(n);
    for (let k = 0; k < n; k++) { arr[k] = t0 + prof[2 * k]; dep[k] = t0 + prof[2 * k + 1]; }
    const sched = Float64Array.from(arr);
    const hasRt = !!(rt && rt.stops.length);
    if (rt && rt.stops.length) {
      let u = 0;
      let carry = 0;
      for (let k = 0; k < n; k++) {
        while (u < rt.stops.length && rt.stops[u][0] < k) u++;
        const upd = u < rt.stops.length && rt.stops[u][0] === k ? rt.stops[u] : null;
        if (upd) {
          const a = upd[1] ?? upd[2]!;
          const d = upd[2] ?? upd[1]!;
          carry = d - dep[k];
          arr[k] = a; dep[k] = d;
        } else {
          arr[k] += carry; dep[k] += carry;
        }
      }
    }
    for (let k = 0; k < n; k++) {
      if (k > 0 && arr[k] < dep[k - 1]) arr[k] = dep[k - 1];
      if (dep[k] < arr[k]) dep[k] = arr[k];
    }
    return { arr, dep, sched, hasRt };
  }

  /** Positions of every vehicle running now (t0) and a few seconds ahead (t1), for client-side interpolation. Delay = predicted − scheduled arrival at the next stop.
   *  `live.offsets`: metres to add to the timetable distance per trip key (live positions, shared/realtime-positions.ts);
   *  `live.hide`: trip keys to leave out (reported cancelled by another source). */
  snapshot(nowMs: number, rtData: RTData | null, aheadSec = 6, withTracks = false, live?: { offsets?: Map<string, number>; hide?: Set<string> }): VehiclesSnapshot {
    const t0 = Math.floor(nowMs / 1000);
    const t1 = t0 + aheadSec;
    const today = berlinYmd(nowMs);
    const vehicles: VehicleRow[] = [];
    const counts: Record<string, number> = {};
    let withRealtime = 0;
    const tracks: number[] = [];
    const trackOff: number[] = [];
    const MAX_LATE = 3 * 3600;

    for (const ymd of [addDays(today, -1), today]) {
      const base = serviceDayBase(ymd);
      const list = this.tripsOn(ymd);
      const s = t0 - base;
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        const start = this.index.trips.t0[i];
        if (s < start - 600 || s > this.tripEnd[i] + MAX_LATE) continue;
        const tripId = this.index.trips.id[i];
        const rt = rtData?.trips.get(`${tripId}|${ymd}`);
        if (rt?.canceled) continue;
        if (live?.hide?.has(`${tripId}|${ymd}`)) continue;
        const { arr, dep, sched, hasRt } = this.times(i, base, rt);
        const n = arr.length;
        if (t0 < dep[0] || t0 > arr[n - 1]) continue;
        const pi = this.index.trips.p[i];
        const pat = this.index.patterns[pi];
        const estAt = (t: number) => {
          if (t <= dep[0]) return pat.d[0];
          if (t >= arr[n - 1]) return pat.d[n - 1];
          let k = 0;
          while (k < n - 1 && dep[k] <= t) k++; // first stop whose departure is after t
          // now dep[k-1] <= t < dep[k]
          if (t >= arr[k]) return pat.d[k]; // dwelling at stop k
          const span = arr[k] - dep[k - 1];
          const f = span > 0 ? (t - dep[k - 1]) / span : 1;
          return pat.d[k - 1] + f * (pat.d[k] - pat.d[k - 1]);
        };
        // a live fix shifts the vehicle along its track; between fixes it keeps the timetable's pace (dead reckoning)
        const liveOff = live?.offsets?.get(`${tripId}|${ymd}`) ?? 0;
        const distAt = liveOff ? (t: number) => Math.max(pat.d[0], Math.min(pat.d[n - 1], estAt(t) + liveOff)) : estAt;
        const p0 = this.pointAt(pi, distAt(t0));
        let next = 0;
        while (next < n - 1 && arr[next] <= t0) next++;
        const delay = hasRt ? arr[next] - sched[next] : null;
        if (!inBerlin(p0[0], p0[1])) continue;
        const d1 = distAt(t1);
        const p1 = this.pointAt(pi, d1);
        const brg = p0[0] === p1[0] && p0[1] === p1[1] ? p0[2] : bearing(p0[0], p0[1], p1[0], p1[1]);
        if (rt) withRealtime++;
        const mode = this.index.routes[pat.r].mode;
        if (withTracks) {
          // the stretch of track the whole train occupies from t0 to t1: [d0, d1, n, n × (lon, lat, dist)], dists relative to the tail
          const d0 = distAt(t0);
          const a = Math.max(pat.d[0], d0 - consistLength(consistFor(mode, this.index.routes[pat.r].name)) - 2);
          const b = Math.max(d1, a + 0.1);
          trackOff.push(tracks.length);
          tracks.push(+(d0 - a).toFixed(1), +(d1 - a).toFixed(1), 0);
          const nAt = tracks.length - 1;
          tracks[nAt] = this.trackBetween(pi, a, b, tracks);
        }
        counts[mode] = (counts[mode] ?? 0) + 1;
        vehicles.push([
          pat.r,
          +p0[0].toFixed(6), +p0[1].toFixed(6),
          +p1[0].toFixed(6), +p1[1].toFixed(6),
          Math.round(brg),
          delay === null ? null : Math.round(delay),
          `${tripId}|${ymd}`,
        ]);
      }
    }
    return { t0, t1, vehicles, counts, withRealtime, ...(withTracks ? { tracks: Float64Array.from(tracks), trackOff: Int32Array.from(trackOff) } : {}) };
  }

  private tripIdx: Map<string, number> | null = null;

  /** Trip index for a trip id (lookup table built on first use). */
  tripIndex(tripId: string): number {
    if (!this.tripIdx) {
      this.tripIdx = new Map();
      this.index.trips.id.forEach((id, i) => this.tripIdx!.set(id, i));
    }
    return this.tripIdx.get(tripId) ?? -1;
  }

  /** Headsign and route for one trip instance (for popups). */
  describe(key: string): { route: string; mode: string; headsign: string } | null {
    const [tripId] = key.split('|');
    const i = this.tripIndex(tripId);
    if (i < 0) return null;
    const pat = this.index.patterns[this.index.trips.p[i]];
    const r = this.index.routes[pat.r];
    return { route: r.name, mode: r.mode, headsign: pat.h };
  }

  /** Full stop list of one trip instance (`tripId|YYYYMMDD`) with scheduled and realtime-predicted times. */
  tripDetail(key: string, rtData: RTData | null, nowMs = Date.now()): TripDetail | null {
    const [tripId, ymd] = key.split('|');
    const i = this.tripIndex(tripId);
    if (i < 0) return null;
    const day = /^\d{8}$/.test(ymd ?? '') ? ymd : berlinYmd(nowMs);
    const base = serviceDayBase(day);
    const rt = rtData?.trips.get(`${tripId}|${day}`);
    const { arr, dep, sched, hasRt } = this.times(i, base, rt);
    const pat = this.index.patterns[this.index.trips.p[i]];
    const r = this.index.routes[pat.r];
    const n = arr.length;
    const now = nowMs / 1000;
    let next = 0;
    while (next < n - 1 && dep[next] <= now) next++;
    const t0 = base + this.index.trips.t0[i];
    const prof = this.index.profiles[this.index.trips.f[i]];
    const stops = pat.st.map((s, k) => {
      const st = this.index.stops[s];
      // the first stop is about departing, the others about arriving
      const t = k === 0 ? t0 + prof[1] : sched[k];
      const p = hasRt ? (k === 0 ? dep[0] : arr[k]) : null;
      return { name: st.name, lon: st.lon, lat: st.lat, t, p };
    });
    return {
      key: `${tripId}|${day}`,
      route: r.name,
      mode: r.mode,
      color: lineColor(r.name, r.mode, r.color),
      line: lineKey(r.mode, r.name),
      headsign: pat.h,
      origin: stops[0]?.name ?? '',
      realtime: hasRt,
      delay: hasRt ? Math.round(arr[next] - sched[next]) : null,
      next,
      stops,
    };
  }
}
