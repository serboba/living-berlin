// Live vehicle positions from BVG's HAFAS "radar" (via v6.bvg.transport.rest), matched to our GTFS trips.
//
// Server side (server/src/feeds/bvg-radar.ts): parseRadar() turns radar movements into a compact wire format.
// Browser side (web/src/transit/engine.worker.ts): LiveMatcher matches each movement to a running GTFS trip instance
// (same line name + planned times at nearby stops), projects the live point onto that trip's shape and turns it into a
// distance offset against the timetable estimate. TransitEngine.snapshot() adds the offset, so the vehicle keeps
// moving at timetable pace between fixes (dead reckoning) and articulated trains still follow the track.
//
// HAFAS ids are not GTFS ids: matching is done on the timetable itself (see LiveMatcher.match).

import { distM, toXY } from './geo.ts';
import { serviceDayBase, berlinYmd, type TransitEngine } from './transit-engine.ts';
import type { Mode } from './transit.ts';
import type { RTData } from './rt.ts';

/** Stop hint: [lon, lat, planned time (s epoch)] */
export type StopHint = [number, number, number];

/** One live vehicle: [hafasTripId, line name, mode, lon, lat, cancelled 0|1, delay (s) | null, stop hints...] */
export type LiveRow = [string, string, Mode, number, number, 0 | 1, number | null, StopHint[]];

export interface LiveWire {
  /** Time the positions refer to (s epoch). */
  t: number;
  /** HAFAS realtime data timestamp (s epoch), if given. */
  rtAt: number | null;
  /** Number of radar calls this poll used. */
  calls: number;
  v: LiveRow[];
}

const PRODUCT_MODE: Record<string, Mode> = {
  suburban: 'sbahn', subway: 'ubahn', tram: 'tram', bus: 'bus', ferry: 'ferry', regional: 'rail', express: 'rail',
};

const epoch = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.round(t / 1000) : null;
};

/** Radar movements (hafas-client format) → compact rows. Unknown products and movements without a location are dropped. */
export function parseRadar(movements: any[]): LiveRow[] {
  const out: LiveRow[] = [];
  for (const m of movements ?? []) {
    const loc = m?.location;
    const mode = PRODUCT_MODE[m?.line?.product];
    if (!m?.tripId || !mode || typeof loc?.longitude !== 'number' || typeof loc?.latitude !== 'number') continue;
    const hints: StopHint[] = [];
    let delay: number | null = null;
    const so: any[] = m.nextStopovers ?? [];
    let remaining = 0, cancelledLeft = 0;
    for (let k = 0; k < so.length; k++) {
      const s = so[k];
      const sl = s?.stop?.location;
      const planned = epoch(s?.plannedDeparture) ?? epoch(s?.plannedArrival);
      if (sl && typeof sl.longitude === 'number' && planned !== null && hints.length < 4) {
        hints.push([+sl.longitude.toFixed(6), +sl.latitude.toFixed(6), planned]);
      }
      if (k > 0) {
        remaining++;
        if (s?.cancelled) cancelledLeft++;
        if (delay === null) delay = s?.arrivalDelay ?? s?.departureDelay ?? null;
      }
    }
    const cancelled: 0 | 1 = m.cancelled || (remaining > 0 && cancelledLeft === remaining) ? 1 : 0;
    out.push([String(m.tripId), String(m.line.name ?? ''), mode, +loc.longitude.toFixed(6), +loc.latitude.toFixed(6), cancelled, delay, hints]);
  }
  return out;
}

/** Split a bbox into an n × n grid of [north, west, south, east] tiles. */
export function tiles(b: { west: number; south: number; east: number; north: number }, n: number): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  const dx = (b.east - b.west) / n, dy = (b.north - b.south) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const w = b.west + j * dx, s = b.south + i * dy;
    out.push([+(s + dy).toFixed(4), +w.toFixed(4), +s.toFixed(4), +(w + dx).toFixed(4)]);
  }
  return out;
}

// ---------- matching (browser worker) ----------

/** A live fix projected onto a GTFS trip instance. */
export interface LiveFix {
  key: string; // `${tripId}|${ymd}`
  hafasId: string;
  /** Distance along the pattern (m) at time t. */
  dist: number;
  t: number;
  /** Live distance minus the timetable estimate at t (m). */
  offset: number;
  /** Distance from the live point to the trip's track (m). */
  off: number;
}

export interface MatchStats {
  total: number;
  matched: number;
  ambiguous: number;
  noCandidate: number;
  noMatch: number;
  tooFar: number;
  cancelled: number;
  /** Median |offset| (m) of matched vehicles. */
  medianOffset: number | null;
  ms: number;
}

const MAX_STOP_M = 350; // hint stop to GTFS stop
const MAX_TIME_S = 90; // planned time difference
const MAX_TRACK_M = 250; // live point to the trip's track
const MAX_OFFSET_M = 3000; // larger corrections are treated as a bad match

interface Cand { i: number; ymd: string; base: number }

/** Distance along pattern p at time t, given adjusted arr/dep (same rule as TransitEngine.snapshot). */
export function distAtTime(pd: number[], arr: Float64Array, dep: Float64Array, t: number): number {
  const n = arr.length;
  if (t <= dep[0]) return pd[0];
  if (t >= arr[n - 1]) return pd[n - 1];
  let k = 0;
  while (k < n - 1 && dep[k] <= t) k++;
  if (t >= arr[k]) return pd[k];
  const span = arr[k] - dep[k - 1];
  const f = span > 0 ? (t - dep[k - 1]) / span : 1;
  return pd[k - 1] + f * (pd[k] - pd[k - 1]);
}

export class LiveMatcher {
  /** Matched fixes by GTFS trip key. */
  fixes = new Map<string, LiveFix>();
  /** GTFS trip keys HAFAS reports as cancelled. */
  cancelled = new Set<string>();
  stats: MatchStats = { total: 0, matched: 0, ambiguous: 0, noCandidate: 0, noMatch: 0, tooFar: 0, cancelled: 0, medianOffset: null, ms: 0 };
  /** Offsets currently applied (blended toward the fixes). */
  private shown = new Map<string, number>();
  private lastBlend = 0;

  constructor(readonly engine: TransitEngine) {}

  /** Active trip instances by line name (+ mode), around time `t` (s). */
  private candidates(t: number): Map<string, Cand[]> {
    const idx = this.engine.index;
    const by = new Map<string, Cand[]>();
    const today = berlinYmd(t * 1000);
    const y = new Date(Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1, +today.slice(6, 8)) - 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
    for (const ymd of [y, today]) {
      const base = serviceDayBase(ymd);
      const s = t - base;
      const list = this.engine.tripsOn(ymd);
      for (let j = 0; j < list.length; j++) {
        const i = list[j];
        const t0 = idx.trips.t0[i];
        if (s < t0 - 1800) continue;
        const prof = idx.profiles[idx.trips.f[i]];
        if (s > t0 + prof[prof.length - 2] + 2 * 3600) continue;
        const r = idx.routes[idx.patterns[idx.trips.p[i]].r];
        const k = `${r.mode}:${r.name.toUpperCase()}`;
        let a = by.get(k);
        if (!a) by.set(k, (a = []));
        a.push({ i, ymd, base });
      }
    }
    return by;
  }

  /** Match a radar snapshot to GTFS trip instances. `rt` is the GTFS-RT window the engine uses (for the offsets). */
  match(live: LiveWire, rt: RTData | null) {
    const t0 = performance.now();
    const idx = this.engine.index;
    const byLine = this.candidates(live.t);
    const fixes = new Map<string, LiveFix>();
    const cancelled = new Set<string>();
    const st: MatchStats = { total: live.v.length, matched: 0, ambiguous: 0, noCandidate: 0, noMatch: 0, tooFar: 0, cancelled: 0, medianOffset: null, ms: 0 };
    const used = new Set<string>();
    for (const row of live.v) {
      const [hid, line, mode, lon, lat, canc, , hints] = row;
      // regional trains: HAFAS says "RE1", GTFS says "RE1" too; S-Bahn/U-Bahn/tram/bus names match as-is
      const cands = byLine.get(`${mode}:${line.toUpperCase()}`);
      if (!cands?.length || !hints.length) { st.noCandidate++; continue; }
      let best: Cand | null = null, bestScore = -1, bestErr = Infinity, second = -1, secondErr = Infinity;
      for (const c of cands) {
        const pat = idx.patterns[idx.trips.p[c.i]];
        const prof = idx.profiles[idx.trips.f[c.i]];
        const start = c.base + idx.trips.t0[c.i];
        let score = 0, err = 0;
        for (const [hl, ha, ht] of hints) {
          // quick reject on time: the planned time must fall inside the trip (± tolerance)
          if (ht < start - MAX_TIME_S || ht > start + prof[prof.length - 2] + MAX_TIME_S) continue;
          let ok = false;
          for (let k = 0; k < pat.st.length; k++) {
            const tk = start + prof[2 * k + 1];
            const ta = start + prof[2 * k];
            const dt = Math.min(Math.abs(tk - ht), Math.abs(ta - ht));
            if (dt > MAX_TIME_S) continue;
            const s = idx.stops[pat.st[k]];
            if (distM(s.lon, s.lat, hl, ha) > MAX_STOP_M) continue;
            ok = true; err += dt; break;
          }
          if (ok) score++;
        }
        if (score === 0) continue;
        if (score > bestScore || (score === bestScore && err < bestErr)) {
          if (best) { second = bestScore; secondErr = bestErr; }
          best = c; bestScore = score; bestErr = err;
        } else if (score > second || (score === second && err < secondErr)) { second = score; secondErr = err; }
      }
      const need = Math.min(2, hints.length);
      if (!best || bestScore < need) { st.noMatch++; continue; }
      // two trips of the same line at the same stops and times (duplicates in the timetable): don't guess
      if (second === bestScore && secondErr - bestErr < 30) { st.ambiguous++; continue; }
      const key = `${idx.trips.id[best.i]}|${best.ymd}`;
      if (used.has(key)) { st.ambiguous++; continue; }
      used.add(key);
      if (canc) { cancelled.add(key); st.cancelled++; continue; }
      const proj = this.project(best.i, lon, lat, live.t, best.base, rt?.trips.get(key));
      if (!proj || proj.off > MAX_TRACK_M || Math.abs(proj.offset) > MAX_OFFSET_M) { st.tooFar++; continue; }
      fixes.set(key, { key, hafasId: hid, t: live.t, ...proj });
      st.matched++;
    }
    const offs = [...fixes.values()].map((f) => Math.abs(f.offset)).sort((a, b) => a - b);
    st.medianOffset = offs.length ? Math.round(offs[offs.length >> 1]) : null;
    st.ms = Math.round(performance.now() - t0);
    this.fixes = fixes;
    this.cancelled = cancelled;
    this.stats = st;
  }

  /** Project a point onto trip i's track near its timetable position; returns distance along, offset vs estimate, and distance off the track. */
  project(i: number, lon: number, lat: number, t: number, base: number, rt: RTData['trips'] extends Map<string, infer V> ? V | undefined : never) {
    const idx = this.engine.index;
    const p = idx.trips.p[i];
    const pat = idx.patterns[p];
    const { arr, dep } = this.engine.times(i, base, rt);
    const est = distAtTime(pat.d, arr, dep, t);
    // search the track within ±MAX_OFFSET_M of the estimate, so loops and out-and-back routes snap to the right side
    const lo = est - MAX_OFFSET_M, hi = est + MAX_OFFSET_M;
    const [px, py] = toXY(lon, lat);
    let bestD = Infinity, bestAlong = est;
    const seg = (ax: number, ay: number, ad: number, bx: number, by: number, bd: number) => {
      if (bd < lo || ad > hi) return;
      const vx = bx - ax, vy = by - ay;
      const l2 = vx * vx + vy * vy;
      const f = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
      const d = Math.hypot(ax + f * vx - px, ay + f * vy - py);
      const along = ad + f * (bd - ad);
      // prefer the candidate nearest to the estimate when two are about as close (parallel tracks)
      const score = d + Math.abs(along - est) * 0.02;
      if (score < bestD) { bestD = score; bestAlong = along; }
    };
    if (pat.s < 0) {
      for (let k = 0; k + 1 < pat.st.length; k++) {
        const a = idx.stops[pat.st[k]], b = idx.stops[pat.st[k + 1]];
        const [ax, ay] = toXY(a.lon, a.lat), [bx, by] = toXY(b.lon, b.lat);
        seg(ax, ay, pat.d[k], bx, by, pat.d[k + 1]);
      }
    } else {
      const sh = idx.shapes[pat.s];
      let [ax, ay] = toXY(sh.c[0] / 1e5, sh.c[1] / 1e5);
      for (let k = 1; k < sh.d.length; k++) {
        const [bx, by] = toXY(sh.c[2 * k] / 1e5, sh.c[2 * k + 1] / 1e5);
        seg(ax, ay, sh.d[k - 1], bx, by, sh.d[k]);
        ax = bx; ay = by;
      }
    }
    if (!Number.isFinite(bestD)) return null;
    const dist = Math.max(pat.d[0], Math.min(pat.d[pat.d.length - 1], bestAlong));
    // real distance off the track (without the tie-break term)
    const q = this.pointOn(p, dist);
    return { dist, offset: dist - est, off: q ? distM(q[0], q[1], lon, lat) : 0 };
  }

  private pointOn(p: number, dist: number): [number, number] | null {
    const idx = this.engine.index;
    const pat = idx.patterns[p];
    if (pat.s < 0) {
      let k = 0;
      while (k < pat.d.length - 2 && pat.d[k + 1] < dist) k++;
      const a = idx.stops[pat.st[k]], b = idx.stops[pat.st[k + 1]];
      if (!a || !b) return null;
      const f = pat.d[k + 1] > pat.d[k] ? Math.min(1, Math.max(0, (dist - pat.d[k]) / (pat.d[k + 1] - pat.d[k]))) : 0;
      return [a.lon + f * (b.lon - a.lon), a.lat + f * (b.lat - a.lat)];
    }
    const sh = idx.shapes[pat.s];
    let k = 1;
    while (k < sh.d.length - 1 && sh.d[k] < dist) k++;
    const f = sh.d[k] > sh.d[k - 1] ? Math.min(1, Math.max(0, (dist - sh.d[k - 1]) / (sh.d[k] - sh.d[k - 1]))) : 0;
    return [(sh.c[2 * k - 2] + f * (sh.c[2 * k] - sh.c[2 * k - 2])) / 1e5, (sh.c[2 * k - 1] + f * (sh.c[2 * k + 1] - sh.c[2 * k - 1])) / 1e5];
  }

  /**
   * Offsets to apply now (m along the track), blended so a new fix slides the vehicle instead of teleporting it.
   * Fixes older than maxAgeS fade back to the timetable estimate.
   */
  offsets(nowS: number, maxAgeS = 90): Map<string, number> {
    const dt = this.lastBlend ? Math.min(30, Math.max(0, nowS - this.lastBlend)) : 30;
    this.lastBlend = nowS;
    const target = new Map<string, number>();
    for (const f of this.fixes.values()) if (nowS - f.t < maxAgeS) target.set(f.key, f.offset);
    const out = new Map<string, number>();
    for (const key of new Set([...target.keys(), ...this.shown.keys()])) {
      const want = target.get(key) ?? 0;
      const cur = this.shown.get(key) ?? (target.has(key) ? 0 : want);
      const diff = want - cur;
      // up to 12 m/s plus a third of the gap per step
      const step = Math.min(Math.abs(diff), 12 * dt + Math.abs(diff) / 3);
      const next = Math.abs(diff) < 3 ? want : cur + Math.sign(diff) * step;
      if (!target.has(key) && Math.abs(next) < 1) { this.shown.delete(key); continue; }
      this.shown.set(key, next);
      out.set(key, next);
    }
    return out;
  }

  /** Keys whose position currently comes from a fresh live fix. */
  liveKeys(nowS: number, maxAgeS = 90): Set<string> {
    const s = new Set<string>();
    for (const f of this.fixes.values()) if (nowS - f.t < maxAgeS) s.add(f.key);
    return s;
  }
}
