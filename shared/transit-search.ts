// Transit search for the browser's transit worker: stations (stop poles grouped by name and proximity), lines,
// live departure boards and line views. Pure (no DOM): runs in the Web Worker and in tests. Lookup tables are built
// lazily on first use from the engine's index; times come from TransitEngine.times(), so realtime delays apply.

import { berlinYmd, serviceDayBase, type TransitEngine } from './transit-engine.ts';
import { isReplacement, lineColor, lineKey, type Mode } from './transit.ts';
import { distM } from './geo.ts';
import { simplify } from './transit-lines.ts';
import type { RTData } from './rt.ts';

// ---------- names ----------

/** "S+U Alexanderplatz Bhf (Berlin) [Tram]" → "S+U Alexanderplatz Bhf" */
export function cleanStop(s: string): string {
  return s.replace(/\s*\((Berlin|Bln)\)/gi, '').replace(/\s*\[[^\]]*\]/g, '').replace(/\s{2,}/g, ' ').trim();
}
/** "S+U Alexanderplatz Bhf (Berlin)" → "Alexanderplatz Bhf" */
export function shortStop(s: string): string {
  return cleanStop(s).replace(/^(S\+U|S|U)\s+/, '');
}
/** Display name of a station: no "S+U"/"U"/"S" prefix, no "(Berlin)", no "Bhf". "Alexanderplatz", "Hermannplatz/Urbanstr." */
export function stationName(raw: string): string {
  return shortStop(raw).replace(/^Berlin,?\s+/, '').replace(/^(S\+U|S|U)\s+/, '').replace(/\s+Bhf\b\.?/g, '').replace(/\s{2,}/g, ' ').trim() || cleanStop(raw);
}

/**
 * Search normalisation: lower case, umlauts and accents folded (ä/ae → a), ß/ss → s, "straße" → "str",
 * punctuation → spaces. Applied to names and queries alike, so "Straußberger" matches "Strausberger",
 * "Schoenhauser" matches "Schönhauser" and "Friedrichstraße" matches "Friedrichstr.".
 */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ss/g, 's')
    .replace(/stras?e\b/g, 'str')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
export const words = (s: string) => normalize(s).split(' ').filter(Boolean);

/** Levenshtein distance between q and the closest prefix of w (lengths q±1), capped at max+1. */
function prefixDistance(q: string, w: string, max: number): number {
  let best = max + 1;
  for (let L = Math.max(1, q.length - max); L <= Math.min(w.length, q.length + max); L++) {
    const p = w.slice(0, L);
    let prev = Array.from({ length: p.length + 1 }, (_, j) => j);
    for (let i = 1; i <= q.length; i++) {
      const cur = [i];
      let rowMin = i;
      for (let j = 1; j <= p.length; j++) {
        const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (q[i - 1] === p[j - 1] ? 0 : 1));
        cur.push(v);
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) { prev = cur; break; }
      prev = cur;
    }
    if (prev.length === p.length + 1) best = Math.min(best, prev[p.length]);
  }
  return best;
}

/**
 * Score a name (its normalised words) against query words: 100 exact, 90 every query word starts a name word and
 * the first matches the first word, 80 every query word starts some name word, 60 the query is a substring,
 * 40 every query word matches with one typo (two for long words), 0 no match.
 */
export function matchScore(nameWords: string[], q: string[]): number {
  if (!q.length) return 0;
  const name = nameWords.join(' ');
  const qs = q.join(' ');
  if (name === qs) return 100;
  const prefixAll = q.every((t) => nameWords.some((w) => w.startsWith(t)));
  if (prefixAll) return nameWords[0]?.startsWith(q[0]) ? 90 : 80;
  if (nameWords.join('').includes(q.join(''))) return 60;
  const fuzzyAll = q.every((t) => nameWords.some((w) => w.startsWith(t) || (t.length >= 4 && prefixDistance(t, w, t.length >= 8 ? 2 : 1) <= (t.length >= 8 ? 2 : 1))));
  return fuzzyAll ? 40 : 0;
}

// ---------- result shapes ----------

export interface LineRef { key: string; name: string; mode: Mode; color: string }

export interface StationHit {
  kind: 'station';
  id: number;
  name: string;
  lon: number;
  lat: number;
  modes: Mode[];
  lines: LineRef[];
  /** metres from the "near" point, when given */
  dist?: number;
}
export interface LineHit extends LineRef { kind: 'line'; /** e.g. "Alt-Tegel – Alt-Mariendorf" */ ends: string; replacement: boolean }
export interface SearchResults { q: string; lines: LineHit[]; stations: StationHit[] }

export interface Departure {
  key: string; // trip key `${tripId}|${ymd}`, as used by the vehicles layer
  line: LineRef;
  headsign: string;
  /** scheduled departure (s epoch) */
  t: number;
  /** predicted departure (s epoch) when realtime data covers the trip, else null */
  p: number | null;
  delay: number | null;
  canceled: boolean;
  /** the vehicle is on its way now (between its first and last stop) */
  running: boolean;
}
export interface DeparturesResult {
  station: StationHit;
  now: number; // s epoch
  departures: Departure[];
}

export interface LineStop { station: number; name: string; lon: number; lat: number; lines: LineRef[] }
export interface LineVehicle {
  key: string;
  dir: number;
  /** index in that direction's stops of the stop the vehicle is at, or heading to */
  idx: number;
  at: boolean;
  delay: number | null;
  /** predicted (or scheduled) arrival at stop idx, s epoch */
  eta: number;
  headsign: string;
}
export interface LineResult {
  line: LineRef;
  replacement: boolean;
  directions: { headsign: string; stops: LineStop[] }[];
  vehicles: LineVehicle[];
  /** flat [lon, lat, ...] polylines (degrees) of the line's main routes */
  paths: number[][];
  bbox: [number, number, number, number];
  now: number;
}

/** Bits of StationsResult.modes. */
export const MODE_BIT: Record<Mode, number> = { ubahn: 1, sbahn: 2, tram: 4, bus: 8, rail: 16, ferry: 32 };
/** All stations, columnar: modes is a bitmask of MODE_BIT (a station is a U/S/regional station when it has that bit). */
export interface StationsResult { id: number[]; name: string[]; lon: number[]; lat: number[]; modes: number[] }

// ---------- internal tables ----------

interface Group {
  id: number;
  name: string;
  words: string[];
  lon: number;
  lat: number;
  stops: number[];
  modes: Set<Mode>;
  lines: Set<string>;
  weight: number;
}
interface LineInfo { ref: LineRef; routes: number[]; patterns: number[]; trips: number; words: string; replacement: boolean }

const MODE_RANK: Record<Mode, number> = { ubahn: 0, sbahn: 1, tram: 2, bus: 3, rail: 4, ferry: 5 };
const CLUSTER_M = 650;

function addDays(ymd: string, n: number): string {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) + n * 86_400_000);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}


type TripRt = RTData['trips'] extends Map<string, infer V> ? V : never;

export class TransitSearch {
  private groups: Group[] = [];
  private stopGroup!: Int32Array;
  private lineInfo = new Map<string, LineInfo>();
  private patternTrips: Int32Array[] = [];
  private stopPatterns: [number, number][][] = []; // stop → [pattern, position]
  private dayMasks = new Map<string, Uint8Array>();

  constructor(readonly engine: TransitEngine) {
    this.build();
  }

  // ---------- tables ----------

  private build() {
    const idx = this.engine.index;
    const nP = idx.patterns.length;
    // trips per pattern
    const counts = new Int32Array(nP);
    for (const p of idx.trips.p) counts[p]++;
    const lists = Array.from({ length: nP }, (_, p) => new Int32Array(counts[p]));
    const fill = new Int32Array(nP);
    idx.trips.p.forEach((p, i) => { lists[p][fill[p]++] = i; });
    this.patternTrips = lists;

    // stop → patterns, stop → lines
    this.stopPatterns = idx.stops.map(() => []);
    const stopLines = idx.stops.map(() => new Set<string>());
    const stopWeight = new Float64Array(idx.stops.length);
    idx.patterns.forEach((pat, p) => {
      const r = idx.routes[pat.r];
      const key = lineKey(r.mode, r.name);
      let li = this.lineInfo.get(key);
      if (!li) {
        li = { ref: { key, name: r.name, mode: r.mode, color: lineColor(r.name, r.mode, r.color) }, routes: [], patterns: [], trips: 0, words: normalize(r.name).replace(/ /g, ''), replacement: isReplacement(r.mode, r.name) };
        this.lineInfo.set(key, li);
      }
      if (!li.routes.includes(pat.r)) li.routes.push(pat.r);
      li.patterns.push(p);
      li.trips += counts[p];
      pat.st.forEach((s, k) => {
        this.stopPatterns[s].push([p, k]);
        stopLines[s].add(key);
        stopWeight[s] += counts[p];
      });
    });

    // stations: poles grouped by display name, split where poles of the same name are far apart
    const byName = new Map<string, number[]>();
    idx.stops.forEach((s, i) => {
      if (!this.stopPatterns[i].length) return;
      const k = normalize(stationName(s.name));
      let a = byName.get(k);
      if (!a) byName.set(k, (a = []));
      a.push(i);
    });
    const clusters: { key: string; stops: number[]; lon: number; lat: number }[] = [];
    for (const [key, stops] of byName) {
      const local: typeof clusters = [];
      for (const s of stops) {
        const st = idx.stops[s];
        const c = local.find((c) => distM(c.lon, c.lat, st.lon, st.lat) < CLUSTER_M);
        if (c) { c.stops.push(s); const n = c.stops.length; c.lon += (st.lon - c.lon) / n; c.lat += (st.lat - c.lat) / n; }
        else local.push({ key, stops: [s], lon: st.lon, lat: st.lat });
      }
      clusters.push(...local);
    }
    // "Hermannplatz/Urbanstr." joins "Hermannplatz" when it is right there (bus stops around a rail station)
    const byKey = new Map<string, typeof clusters>();
    for (const c of clusters) { const a = byKey.get(c.key) ?? []; a.push(c); byKey.set(c.key, a); }
    const merged = new Set<(typeof clusters)[0]>();
    for (const c of clusters) {
      const raw = stationName(idx.stops[c.stops[0]].name);
      const slash = raw.indexOf('/');
      if (slash <= 0) continue;
      const parent = byKey.get(normalize(raw.slice(0, slash)))?.find((p) => distM(p.lon, p.lat, c.lon, c.lat) < 450);
      if (!parent || merged.has(parent)) continue;
      parent.stops.push(...c.stops);
      merged.add(c);
    }
    this.stopGroup = new Int32Array(idx.stops.length).fill(-1);
    for (const c of clusters) {
      if (merged.has(c)) continue;
      const id = this.groups.length;
      // name and position from the busiest pole whose name is the group's own (not a merged "X/Y" stop)
      const own = c.stops.filter((s) => normalize(stationName(idx.stops[s].name)) === c.key);
      const main = (own.length ? own : c.stops).reduce((a, b) => (stopWeight[b] > stopWeight[a] ? b : a));
      const lines = new Set<string>();
      const modes = new Set<Mode>();
      let weight = 0, lon = 0, lat = 0;
      for (const s of c.stops) {
        this.stopGroup[s] = id;
        stopLines[s].forEach((l) => { lines.add(l); modes.add(this.lineInfo.get(l)!.ref.mode); });
        weight += stopWeight[s];
        lon += idx.stops[s].lon; lat += idx.stops[s].lat;
      }
      const rawMain = idx.stops[main].name;
      const prefix = cleanStop(rawMain).match(/^(S\+U|S|U)\s/)?.[1] ?? '';
      const name = stationName(rawMain);
      // own-name poles only for the position, so merged bus stops don't pull the pin off the station
      const pos = own.length ? own : c.stops;
      lon = pos.reduce((a, s) => a + idx.stops[s].lon, 0) / pos.length;
      lat = pos.reduce((a, s) => a + idx.stops[s].lat, 0) / pos.length;
      this.groups.push({
        id, name, words: [...words(name), ...words(prefix.replace('+', ' ')), ...(/\bBhf\b/.test(rawMain) ? ['bhf'] : [])],
        lon, lat, stops: c.stops, modes, lines, weight,
      });
    }
  }

  private dayMask(ymd: string): Uint8Array {
    let m = this.dayMasks.get(ymd);
    if (m) return m;
    m = new Uint8Array(this.engine.index.trips.id.length);
    for (const i of this.engine.tripsOn(ymd)) m[i] = 1;
    if (this.dayMasks.size > 3) this.dayMasks.delete(this.dayMasks.keys().next().value!);
    this.dayMasks.set(ymd, m);
    return m;
  }

  private lineRefs(keys: Iterable<string>, except?: string): LineRef[] {
    const out: LineInfo[] = [];
    for (const k of keys) { const li = this.lineInfo.get(k); if (li && k !== except) out.push(li); }
    out.sort((a, b) => MODE_RANK[a.ref.mode] - MODE_RANK[b.ref.mode] || +a.replacement - +b.replacement || a.ref.name.localeCompare(b.ref.name, 'de', { numeric: true }));
    return out.map((l) => l.ref);
  }

  private hit(g: Group, near?: [number, number]): StationHit {
    const modes = [...g.modes].sort((a, b) => MODE_RANK[a] - MODE_RANK[b]);
    return {
      kind: 'station', id: g.id, name: g.name, lon: +g.lon.toFixed(6), lat: +g.lat.toFixed(6), modes, lines: this.lineRefs(g.lines),
      ...(near ? { dist: Math.round(distM(near[0], near[1], g.lon, g.lat)) } : {}),
    };
  }

  private stationList: StationsResult | null = null;
  /** Every station once, for the map's station layer (cached). */
  stations(): StationsResult {
    if (this.stationList) return this.stationList;
    const r: StationsResult = { id: [], name: [], lon: [], lat: [], modes: [] };
    for (const g of this.groups) {
      let m = 0;
      g.modes.forEach((x) => { m |= MODE_BIT[x]; });
      r.id.push(g.id); r.name.push(g.name); r.lon.push(+g.lon.toFixed(6)); r.lat.push(+g.lat.toFixed(6)); r.modes.push(m);
    }
    return (this.stationList = r);
  }

  /** Number of station groups (tests, debugging). */
  get stationCount() { return this.groups.length; }
  /** Station group of a stop pole (tests, debugging). */
  stationOf(stop: number) { return this.stopGroup[stop]; }

  // ---------- search ----------

  /** Stations and lines matching q. With an empty q and a `near` point: the closest stations. */
  search(q: string, opts: { near?: [number, number]; limit?: number } = {}): SearchResults {
    const limit = opts.limit ?? 12;
    const qw = words(q);
    if (!qw.length) {
      if (!opts.near) return { q, lines: [], stations: [] };
      const [lon, lat] = opts.near;
      const near = this.groups
        .map((g) => ({ g, d: distM(lon, lat, g.lon, g.lat) }))
        .filter((x) => x.d < 1500)
        .sort((a, b) => a.d - b.d + (b.g.weight - a.g.weight) * 0.002)
        .slice(0, limit)
        .map((x) => this.hit(x.g, opts.near));
      return { q, lines: [], stations: near };
    }
    // lines: the query without spaces against the line name ("u 6" → u6)
    const compact = qw.join('');
    const lines: { li: LineInfo; s: number }[] = [];
    for (const li of this.lineInfo.values()) {
      let s = 0;
      if (li.words === compact) s = 100;
      else if (li.words.startsWith(compact) && /\d|^[a-z]{1,3}$/.test(compact)) s = 70 - (li.words.length - compact.length);
      if (s) lines.push({ li, s: s - (li.replacement ? 5 : 0) });
    }
    lines.sort((a, b) => b.s - a.s || MODE_RANK[a.li.ref.mode] - MODE_RANK[b.li.ref.mode] || b.li.trips - a.li.trips);
    const stations: { g: Group; s: number }[] = [];
    for (const g of this.groups) {
      const s = matchScore(g.words, qw);
      if (s) stations.push({ g, s });
    }
    // busy stations win among equal matches (Alexanderplatz before Alexanderstr.)
    stations.sort((a, b) => b.s - a.s || b.g.weight - a.g.weight || a.g.name.length - b.g.name.length);
    // a query that looks like a line name ("M10", "100", "S41") puts the lines first; the UI decides how to show them
    return {
      q,
      lines: lines.slice(0, 8).map(({ li }) => ({ kind: 'line' as const, ...li.ref, ends: this.ends(li), replacement: li.replacement })),
      stations: stations.slice(0, limit).map(({ g }) => this.hit(g, opts.near)),
    };
  }

  /** "Alt-Tegel – Alt-Mariendorf": first and last station of the line's busiest pattern. */
  private ends(li: LineInfo): string {
    const idx = this.engine.index;
    let best = -1, bestN = -1;
    for (const p of li.patterns) if (this.patternTrips[p].length > bestN) { best = p; bestN = this.patternTrips[p].length; }
    if (best < 0) return '';
    const st = idx.patterns[best].st;
    const a = stationName(idx.stops[st[0]].name), b = stationName(idx.stops[st[st.length - 1]].name);
    return a === b ? `${a} (loop)` : `${a} – ${b}`;
  }

  // ---------- departures ----------

  station(id: number): StationHit | null {
    const g = this.groups[id];
    return g ? this.hit(g) : null;
  }

  /** Next departures at a station: the trips calling at any of its poles in the next `horizonSec`, live delays applied. */
  departures(id: number, nowMs: number, rt: RTData | null, opts: { limit?: number; horizonSec?: number } = {}): DeparturesResult | null {
    const g = this.groups[id];
    if (!g) return null;
    const limit = opts.limit ?? 20;
    const horizon = opts.horizonSec ?? 3600;
    const idx = this.engine.index;
    const now = Math.floor(nowMs / 1000);
    const today = berlinYmd(nowMs);
    const MAX_LATE = 3600; // consider trips scheduled up to an hour ago (they may be running late)
    const rows: Departure[] = [];
    const seen = new Set<string>();
    const inGroup = (s: number) => this.stopGroup[s] === id;
    for (const ymd of [addDays(today, -1), today]) {
      const base = serviceDayBase(ymd);
      const mask = this.dayMask(ymd);
      for (const s of g.stops) {
        for (const [p, k] of this.stopPatterns[s]) {
          const pat = idx.patterns[p];
          // a trip that ends here (or only moves between poles of this station) doesn't depart
          let onward = false;
          for (let j = k + 1; j < pat.st.length; j++) if (!inGroup(pat.st[j])) { onward = true; break; }
          if (!onward) continue;
          const r = idx.routes[pat.r];
          const li = this.lineInfo.get(lineKey(r.mode, r.name))!;
          for (const i of this.patternTrips[p]) {
            if (!mask[i]) continue;
            const prof = idx.profiles[idx.trips.f[i]];
            const sched = base + idx.trips.t0[i] + prof[2 * k + 1];
            if (sched < now - MAX_LATE || sched > now + horizon) continue;
            const tripId = idx.trips.id[i];
            const key = `${tripId}|${ymd}`;
            if (seen.has(key)) continue;
            const trt: TripRt | undefined = rt?.trips.get(key);
            const { arr, dep, hasRt } = this.engine.times(i, base, trt);
            const pred = hasRt ? dep[k] : null;
            const eff = pred ?? sched;
            if (eff < now - 30 || eff > now + horizon) continue;
            seen.add(key);
            const canceled = !!trt?.canceled;
            rows.push({
              key, line: li.ref, headsign: stationName(pat.h || idx.stops[pat.st[pat.st.length - 1]].name),
              t: sched, p: pred === null ? null : Math.round(pred), delay: pred === null ? null : Math.round(pred - sched),
              canceled, running: !canceled && dep[0] <= now && now <= arr[arr.length - 1],
            });
          }
        }
      }
    }
    rows.sort((a, b) => (a.p ?? a.t) - (b.p ?? b.t) || MODE_RANK[a.line.mode] - MODE_RANK[b.line.mode]);
    return { station: this.hit(g), now, departures: rows.slice(0, limit) };
  }

  // ---------- lines ----------

  /** A line: its stops in both main directions, the vehicles on it now (stop they're at or heading to), its route. */
  line(key: string, nowMs: number, rt: RTData | null): LineResult | null {
    const li = this.lineInfo.get(key);
    if (!li) return null;
    const idx = this.engine.index;
    const now = Math.floor(nowMs / 1000);
    const today = berlinYmd(nowMs);
    const mask = this.dayMask(today);
    const todayN = new Map<number, number>();
    for (const p of li.patterns) {
      let n = 0;
      for (const i of this.patternTrips[p]) n += mask[i];
      todayN.set(p, n);
    }
    const weight = (p: number) => todayN.get(p)! * 1000 + this.patternTrips[p].length / 1000 + idx.patterns[p].st.length / 1e6;
    const byWeight = [...li.patterns].sort((a, b) => weight(b) - weight(a));
    /** The main pattern of a direction: the longest of the busy ones (full runs, not short turns). */
    const pickMain = (cands: number[]) => {
      if (!cands.length) return undefined;
      const top = weight(cands[0]);
      return cands.filter((p) => weight(p) >= top * 0.3).reduce((a, b) => (idx.patterns[b].st.length > idx.patterns[a].st.length ? b : a));
    };
    const mainA = pickMain(byWeight)!;
    const seqA = idx.patterns[mainA].st.map((s) => this.stopGroup[s]);
    const posA = new Map<number, number>();
    seqA.forEach((gid, k) => { if (!posA.has(gid)) posA.set(gid, k); });
    /** +1: same direction as the main pattern, -1: opposite, 0: no overlap to tell */
    const dirOf = (p: number): number => {
      if (p === mainA) return 1;
      let up = 0, down = 0, last = -1;
      for (const s of idx.patterns[p].st) {
        const k = posA.get(this.stopGroup[s]);
        if (k === undefined) continue;
        if (last >= 0) { if (k > last) up++; else if (k < last) down++; }
        last = k;
      }
      return up > down ? 1 : down > up ? -1 : 0;
    };
    const dirs = new Map<number, number>(li.patterns.map((p) => [p, dirOf(p)]));
    const mainB = pickMain(byWeight.filter((p) => dirs.get(p) === -1));
    const mains = mainB === undefined ? [mainA] : [mainA, mainB];

    const directions = mains.map((p) => {
      const pat = idx.patterns[p];
      const stops: LineStop[] = [];
      for (const s of pat.st) {
        const gid = this.stopGroup[s];
        if (stops.length && stops[stops.length - 1].station === gid) continue; // two poles of one station in a row
        const g = this.groups[gid];
        stops.push({ station: gid, name: g.name, lon: +g.lon.toFixed(6), lat: +g.lat.toFixed(6), lines: this.lineRefs(g.lines, key).filter((l) => l.name !== li.ref.name).slice(0, 6) });
      }
      return { headsign: stationName(pat.h || stops[stops.length - 1]?.name || ''), stops };
    });

    // vehicles: running trips of every pattern of the line, mapped onto the direction they run in
    const vehicles: LineVehicle[] = [];
    for (const ymd of [addDays(today, -1), today]) {
      const base = serviceDayBase(ymd);
      const m = this.dayMask(ymd);
      const s = now - base;
      for (const p of li.patterns) {
        const dir = dirs.get(p) === -1 && directions.length > 1 ? 1 : 0;
        const dstops = directions[dir].stops;
        const pos = new Map<number, number>();
        dstops.forEach((st, k) => pos.set(st.station, k));
        const pat = idx.patterns[p];
        for (const i of this.patternTrips[p]) {
          if (!m[i]) continue;
          const prof = idx.profiles[idx.trips.f[i]];
          const start = idx.trips.t0[i];
          if (s < start - 600 || s > start + prof[prof.length - 2] + 3 * 3600) continue;
          const tkey = `${idx.trips.id[i]}|${ymd}`;
          const trt: TripRt | undefined = rt?.trips.get(tkey);
          if (trt?.canceled) continue;
          const { arr, dep, sched, hasRt } = this.engine.times(i, base, trt);
          const n = arr.length;
          if (now < dep[0] || now > arr[n - 1]) continue;
          let k = 0;
          while (k < n - 1 && dep[k] <= now) k++;
          const at = arr[k] <= now && now <= dep[k];
          // the stop in the direction's list: this one, or the next one the main pattern shares
          let di = -1;
          for (let j = k; j < n && di < 0; j++) di = pos.get(this.stopGroup[pat.st[j]]) ?? -1;
          if (di < 0) continue;
          vehicles.push({
            key: tkey, dir, idx: di, at: at && pos.get(this.stopGroup[pat.st[k]]) === di,
            delay: hasRt ? Math.round(arr[k] - sched[k]) : null, eta: Math.round(arr[k]),
            headsign: stationName(pat.h || idx.stops[pat.st[n - 1]].name),
          });
        }
      }
    }
    vehicles.sort((a, b) => a.dir - b.dir || a.idx - b.idx || a.eta - b.eta);

    // route drawing: the main patterns plus busy variants (branches), one polyline per distinct shape
    const paths: number[][] = [];
    const usedShapes = new Set<number>();
    const top = todayN.get(mainA) || 1;
    let w = 180, s0 = 90, e = -180, n0 = -90;
    for (const p of byWeight.slice(0, 12)) {
      if (!mains.includes(p) && todayN.get(p)! < top * 0.2) continue;
      const pat = idx.patterns[p];
      if (pat.s >= 0 && usedShapes.has(pat.s)) continue;
      if (pat.s >= 0) usedShapes.add(pat.s);
      let lon: number[], lat: number[];
      if (pat.s >= 0) {
        const c = idx.shapes[pat.s].c;
        lon = []; lat = [];
        for (let k = 0; k < c.length; k += 2) { lon.push(c[k] / 1e5); lat.push(c[k + 1] / 1e5); }
      } else {
        lon = pat.st.map((st) => idx.stops[st].lon); lat = pat.st.map((st) => idx.stops[st].lat);
      }
      const xs = Float64Array.from(lon, (v) => v * 67_800), ys = Float64Array.from(lat, (v) => v * 110_574);
      const keep = simplify(xs, ys, 4);
      const flat: number[] = [];
      for (const k of keep) {
        flat.push(+lon[k].toFixed(5), +lat[k].toFixed(5));
        if (lon[k] < w) w = lon[k]; if (lon[k] > e) e = lon[k]; if (lat[k] < s0) s0 = lat[k]; if (lat[k] > n0) n0 = lat[k];
      }
      paths.push(flat);
      if (paths.length >= 8) break;
    }
    return { line: li.ref, replacement: li.replacement, directions, vehicles, paths, bbox: [w, s0, e, n0], now };
  }
}
