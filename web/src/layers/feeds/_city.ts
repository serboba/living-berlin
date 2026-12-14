// Helpers shared by the City layers (city-food, city-markets, city-landmarks). Not loaded as a layer (leading "_").
// Opening hours arrive from the server as open intervals (minute offsets from Berlin midnight, `base`), so "open now"
// is a cheap lookup here: no opening_hours parser in the browser.
import { WebMercatorViewport } from '@deck.gl/core';
import { themeFor } from '../../map/style.ts';

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

/** Hours window from the server: iv[i] = flat [start, end, flag, ...] in minutes from base; null = unknown. */
export interface Hours { base: number; until: number; day: string; iv: (number[] | null)[] }
export interface Api<T> { updated: number | null; stale: boolean; error: string | null; data: T | null }

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
export const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
export const fmtInt = (n: number) => n.toLocaleString('en');

export const NO_DEPTH = { depthWriteEnabled: false } as const;
/** Same, but drawn over 3D buildings (shops sit inside building footprints; labels should never be cut). */
export const ON_TOP = { depthWriteEnabled: false, depthCompare: 'always' } as const;
export const ADDITIVE_ON_TOP = { depthWriteEnabled: false, depthCompare: 'always', blend: true, blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one' } as const;
export const ADDITIVE = { depthWriteEnabled: false, blend: true, blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one' } as const;
/**
 * Vertical beams are drawn as straight ArcLayer arcs (for the colour gradient). The arc shader normalises the ground
 * direction source→target, which is NaN for a perfectly vertical arc, so the top is nudged ~7 m east.
 */
export const BEAM_EPS = 1e-4;
export const FONT = "'Mona Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";

/** Is the base map dark right now (dusk/night)? Cached for 5 s. */
let darkCache = { at: 0, dark: true };
// dev pages: ?t=<ISO time> previews the base map at another time; follow it so the layer palette matches
const devT = typeof location !== 'undefined' && location.pathname.includes('/dev/') ? Date.parse(new URLSearchParams(location.search).get('t') ?? '') : NaN;
export function isDark(nowMs = Date.now()): boolean {
  if (nowMs - darkCache.at > 5000) darkCache = { at: nowMs, dark: themeFor(new Date(Number.isFinite(devT) ? devT : nowMs)).isDark };
  return darkCache.dark;
}

export type OpenStatus = 'open' | 'closed' | 'unknown' | 'none';
export interface OpenState {
  status: OpenStatus;
  /** Epoch ms of the next change (closing when open, opening when closed); null = beyond the window / unknown. */
  next: number | null;
  /** The current (or next) interval is flagged uncertain by the source. */
  approx: boolean;
}

/**
 * A single "uncertain" interval spanning the whole window is what opening_hours yields for comment-only values
 * ("at events", "Nur nach Terminvereinbarung", "closed temporarily"): that is not "open", the hours are just unknown.
 */
const onlyComment = (iv: number[], h: Hours) => iv.length === 3 && iv[2] === 1 && iv[0] <= 0 && iv[1] >= (h.until - h.base) / 60_000;

/** Open state at `now` from flat intervals. Touching intervals (e.g. across midnight) are chained. */
export function stateAt(iv: number[] | null | undefined, h: Hours, now: number, hasHours = true): OpenState {
  if (!hasHours) return { status: 'none', next: null, approx: false };
  if (!iv || onlyComment(iv, h)) return { status: 'unknown', next: null, approx: false };
  const t = (now - h.base) / 60_000;
  const winEnd = (h.until - h.base) / 60_000;
  if (t < 0 || t >= winEnd) return { status: 'unknown', next: null, approx: false };
  for (let i = 0; i < iv.length; i += 3) {
    if (t >= iv[i] && t < iv[i + 1]) {
      let end = iv[i + 1];
      for (let j = i + 3; j < iv.length && iv[j] <= end; j += 3) end = Math.max(end, iv[j + 1]);
      return { status: 'open', next: end >= winEnd ? null : h.base + end * 60_000, approx: iv[i + 2] === 1 };
    }
    if (iv[i] > t) return { status: 'closed', next: h.base + iv[i] * 60_000, approx: iv[i + 2] === 1 };
  }
  return { status: 'closed', next: null, approx: false };
}

const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short' });
const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export const fmtHM = (epoch: number) => hm.format(epoch);
export const berlinDay = (epoch: number) => ymd.format(epoch);
export function fmtDate(isoDate: string) { return dateFmt.format(Date.parse(isoDate + 'T12:00:00Z')); }

/** "40 min", "2 h 5 min". */
export function fmtDuration(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** "12:00", "tomorrow 06:30", "Tue 11:00". */
export function fmtWhen(epoch: number, now: number): string {
  const d0 = berlinDay(now), d1 = berlinDay(epoch);
  if (d0 === d1) return fmtHM(epoch);
  if (berlinDay(now + 86_400_000) === d1) return fmtHM(epoch) === '00:00' ? 'midnight' : `tomorrow ${fmtHM(epoch)}`;
  return `${dayFmt.format(epoch)} ${fmtHM(epoch)}`;
}

/** Status line, e.g. "Open · closes in 40 min", "Closed · opens 12:00". */
export function statusText(s: OpenState, now: number): string {
  const q = s.approx ? ' (approx.)' : '';
  if (s.status === 'open') {
    if (s.next === null) return `Open now${q}`;
    const dt = s.next - now;
    return dt <= 90 * 60_000 ? `Open · closes in ${fmtDuration(dt)}${q}` : `Open until ${fmtWhen(s.next, now)}${q}`;
  }
  if (s.status === 'closed') return s.next ? `Closed · opens ${dt(s.next, now)}${q}` : 'Closed';
  if (s.status === 'unknown') return 'Hours not machine-readable';
  return 'No opening hours in the data';
}
const dt = (next: number, now: number) => (next - now <= 60 * 60_000 ? `in ${fmtDuration(next - now)}` : fmtWhen(next, now));

/** Today's opening ranges as text ("12:00–16:30, 18:00–22:00", "closed", "open 24 h"). */
export function todayText(iv: number[] | null | undefined, h: Hours, now: number): string | null {
  if (!iv || onlyComment(iv, h)) return null;
  // Berlin midnight of today: base + whole days (DST shifts of ±1 h are absorbed by rounding to the nearest day)
  const k = Math.floor((now - h.base) / 86_400_000 + 1 / 48);
  const s = k * 1440, e = s + 1440;
  const parts: string[] = [];
  let full = false;
  for (let i = 0; i < iv.length; i += 3) {
    const a = Math.max(iv[i], s), b = Math.min(iv[i + 1], e);
    if (b <= a) continue;
    if (a === s && b === e) full = true;
    const startTxt = iv[i] < s ? '00:00' : fmtHM(h.base + iv[i] * 60_000);
    const endTxt = iv[i + 1] > e ? (iv[i + 1] - e <= 8 * 60 ? fmtHM(h.base + iv[i + 1] * 60_000) : '24:00') : iv[i + 1] === e ? '24:00' : fmtHM(h.base + iv[i + 1] * 60_000);
    parts.push(`${startTxt}–${endTxt}${iv[i + 2] ? ' (approx.)' : ''}`);
  }
  if (full) return 'open 24 hours';
  return parts.length ? parts.join(', ') : 'closed today';
}

/** Polls a /api/feeds endpoint on an interval; keeps the last good data. */
export function poller<T>(url: string, everyMs: number, onData: (api: Api<T>) => void) {
  let last: Api<T> | null = null;
  const tick = async () => {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as Api<T>;
      last = { ...j, data: j.data ?? last?.data ?? null };
    } catch (e) {
      last = { updated: last?.updated ?? null, stale: true, error: String(e), data: last?.data ?? null };
    }
    onData(last);
  };
  void tick();
  return setInterval(tick, everyMs);
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared label decluttering for the City layers: one greedy screen-space pass over all registered label sources
// (landmarks first, then markets, then food), run after the camera settles. Layers render only the keys returned.

export interface LabelCandidate {
  key: string; lon: number; lat: number; z: number; text: string; size: number;
  /** Other names of the same place (e.g. its Wikipedia title), for the same-place dedupe. */
  alias?: string[];
  /** A headline label (the most famous landmarks): placed over weak obstacles (line badges), which then make room. */
  strong?: boolean;
}
interface LabelSource { id: string; order: number; candidates(): LabelCandidate[]; onResult(keys: Set<string>): void }

const sources = new Map<string, LabelSource>();

/**
 * Text other layers draw at their own screen positions (station name pills, transit line badges). City labels never
 * overlap an obstacle's box, and a label naming the same place as a nearby obstacle (e.g. the "Alexanderplatz"
 * landmark next to the S+U Alexanderplatz pill) is dropped in favour of the obstacle. Boxes are CSS px of the current
 * camera; called once per declutter pass (after the camera settles), never per frame.
 */
export interface LabelObstacle {
  box: [number, number, number, number]; name?: string; lon?: number; lat?: number;
  /** Strong labels may cover it; the obstacle's layer then reads strongLabelBoxes() and moves out of their way. */
  weak?: boolean;
}
const obstacleSources = new Map<string, () => LabelObstacle[]>();
export function registerLabelObstacles(id: string, fn: () => LabelObstacle[]) { obstacleSources.set(id, fn); requestLabels(); }
/** Screen boxes of the strong labels placed by the last pass; `v` changes only when they do (so a layer that avoids
 *  them can cache on it, and the two passes settle instead of ping-ponging). */
let strong: { v: number; key: string; cam: string; boxes: [number, number, number, number][] } = { v: 0, key: '', cam: '', boxes: [] };
const NO_BOXES = { v: -1, boxes: [] as [number, number, number, number][] };
const camKey = (m: import('maplibre-gl').Map) => { const c = m.getCenter(); return `${c.lng.toFixed(5)}|${c.lat.toFixed(5)}|${m.getZoom().toFixed(3)}|${m.getBearing().toFixed(1)}|${m.getPitch().toFixed(1)}`; };
/** Only for the camera they were placed for (while the camera moves the boxes would be in the wrong place). */
export function strongLabelBoxes(): { v: number; boxes: readonly [number, number, number, number][] } {
  return labelMap && strong.boxes.length && camKey(labelMap) === strong.cam ? strong : NO_BOXES;
}

/** "S+U Alexanderplatz", "Fernsehturm Berlin", "Marienkirche (Berlin-Mitte)" → comparable place names. */
export function placeName(s: string): string {
  return s.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/^(s\+u|s|u)\s+/, '').replace(/\b(berlin|bhf\.?|bahnhof)\b/g, ' ')
    .replace(/[^a-z0-9äöüß]+/g, ' ').trim();
}
/** Ground distance in metres (Berlin latitude), good enough for "the same place". */
const nearM = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => Math.hypot((a.lon - b.lon) * 67_800, (a.lat - b.lat) * 111_320);
const SAME_PLACE_M = 400;
const hooked = new WeakSet<object>();
let labelMap: import('maplibre-gl').Map | null = null;
let labelTimer = 0;

export function registerLabels(map: import('maplibre-gl').Map, src: LabelSource) {
  sources.set(src.id, src);
  labelMap = map;
  if (!hooked.has(map)) {
    hooked.add(map);
    map.on('moveend', () => requestLabels());
    map.on('resize', () => requestLabels());
  }
  requestLabels();
}

/** Schedule a declutter pass (debounced). Call when a layer's candidates change. */
export function requestLabels() {
  clearTimeout(labelTimer);
  labelTimer = window.setTimeout(runLabels, 60);
}

function runLabels() {
  const map = labelMap;
  if (!map) return;
  const canvas = map.getCanvas();
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const c = map.getCenter();
  const vp = new WebMercatorViewport({ width: w, height: h, longitude: c.lng, latitude: c.lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() });
  const boxes: [number, number, number, number][] = [];
  const hard: [number, number, number, number][] = []; // the boxes strong labels must avoid (no weak obstacles)
  const strongBoxes: [number, number, number, number][] = [];
  // names already on screen (obstacles first, then each kept label): a later label of the same place is a duplicate
  const named: { name: string; lon: number; lat: number }[] = [];
  for (const fn of obstacleSources.values()) {
    try {
      for (const o of fn()) {
        boxes.push(o.box);
        if (!o.weak) hard.push(o.box);
        if (o.name && o.lon != null && o.lat != null) named.push({ name: placeName(o.name), lon: o.lon, lat: o.lat });
      }
    } catch { /* an obstacle source must never break the labels */ }
  }
  for (const src of [...sources.values()].sort((a, b) => a.order - b.order)) {
    const keep = new Set<string>();
    for (const l of src.candidates()) {
      const pn = placeName(l.text);
      const names = l.alias ? [pn, ...l.alias.map(placeName)].filter(Boolean) : pn ? [pn] : [];
      if (names.length && named.some((n) => names.includes(n.name) && nearM(n, l) < SAME_PLACE_M)) continue;
      const p = vp.project([l.lon, l.lat, l.z]);
      const x = p[0], y = p[1];
      if (!(x > -50 && x < w + 50 && y > 0 && y < h + 30)) continue;
      const hw = (l.text.length * l.size * 0.56) / 2 + 6;
      const top = y - 10 - l.size * 1.25 - 3, bottom = y - 6;
      const box: [number, number, number, number] = [x - hw, top, x + hw, bottom];
      if ((l.strong ? hard : boxes).some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      hard.push(box);
      if (l.strong) strongBoxes.push(box);
      keep.add(l.key);
      for (const name of names) named.push({ name, lon: l.lon, lat: l.lat });
    }
    src.onResult(keep);
  }
  const key = strongBoxes.map((b) => b.map(Math.round).join(',')).join(';');
  const cam = camKey(map);
  if (key !== strong.key || cam !== strong.cam) strong = { v: strong.v + 1, key, cam, boxes: strongBoxes };
}
