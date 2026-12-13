// Orbital elements for the ISS and the brightest satellites: CelesTrak GP data (TLE format).
// The browser propagates them with SGP4 (satellite.js), so the server only ships elements.
// CelesTrak policy (https://celestrak.org/NORAD/documentation/gp-data-formats.php, FAQ): GP data changes at most every
// 2 hours; clients that download more often get temporary HTTP 403 blocks; on a 403/404 stop and report.
// So: each group is downloaded at most once every 2 h, cached on disk (DATA_DIR/celestrak-<group>.tle) and reused
// across restarts; a 403/404 stops all CelesTrak requests for 24 h. If CelesTrak cannot be reached and nothing is
// cached, the ISS elements come from wheretheiss.at (also at most every 2 h).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Connector } from '../core/connector.ts';
import { getRaw, str } from './_nature-util.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const GP = 'https://celestrak.org/NORAD/elements/gp.php';
const GROUPS = ['stations', 'visual'] as const;
type Group = (typeof GROUPS)[number];
const MIN_FETCH_MS = 2 * 3_600_000; // CelesTrak updates GP data every 2 h
const RETRY_MS = 30 * 60_000; // after a network error
const BLOCK_MS = 24 * 3_600_000; // after a 403/404
const ISS = 25544;
/** From the "stations" group we keep only the crewed stations (the rest is dim cubesats). */
const KEEP_STATIONS = new Set([25544, 48274]); // ISS (ZARYA), CSS (TIANHE)

export interface Tle { name: string; norad: number; line1: string; line2: string }
export interface SpaceData {
  sats: (Tle & { group: Group | 'iss' })[];
  /** When each source's elements were downloaded (ms epoch), and from where. */
  sources: { group: string; fetchedAt: number; from: 'celestrak' | 'wheretheiss.at'; count: number }[];
  /** Set when CelesTrak refused us (403/404): we stopped asking. */
  blocked: string | null;
}

/** Parse 3-line TLE text (name, line 1, line 2). Lines with bad checksums are skipped. */
export function parseTle(text: string): Tle[] {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const out: Tle[] = [];
  for (let i = 0; i + 2 < lines.length; i++) {
    const [a, b, c] = [lines[i], lines[i + 1], lines[i + 2]];
    if (!b?.startsWith('1 ') || !c?.startsWith('2 ') || a.startsWith('1 ') || a.startsWith('2 ')) continue;
    if (!checksumOk(b) || !checksumOk(c)) { i += 2; continue; }
    const norad = parseInt(b.slice(2, 7), 10);
    if (Number.isFinite(norad)) out.push({ name: a.trim(), norad, line1: b, line2: c });
    i += 2;
  }
  return out;
}

export function checksumOk(line: string): boolean {
  if (line.length < 69) return false;
  let s = 0;
  for (const ch of line.slice(0, 68)) s += ch === '-' ? 1 : ch >= '0' && ch <= '9' ? +ch : 0;
  return s % 10 === +line[68];
}

interface Cached { fetchedAt: number; text: string; from: 'celestrak' | 'wheretheiss.at' }
const cache = new Map<string, Cached>();
const lastAttempt = new Map<string, number>();
let blockedUntil = 0;
let blockedReason: string | null = null;
let loaded = false;

const file = (g: string) => path.join(DATA_DIR, `celestrak-${g}.tle`);

function loadDisk() {
  loaded = true;
  for (const g of [...GROUPS, 'iss']) {
    try {
      const f = file(g);
      if (!fs.existsSync(f)) continue;
      const raw = fs.readFileSync(f, 'utf8');
      const m = raw.match(/^# fetchedAt=(\d+) from=(\S+)\n/);
      if (m) cache.set(g, { fetchedAt: +m[1], from: m[2] as Cached['from'], text: raw.slice(m[0].length) });
    } catch (e) {
      console.warn(`[celestrak] cache ${g}:`, e instanceof Error ? e.message : e);
    }
  }
}

function saveDisk(g: string, c: Cached) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(file(g), `# fetchedAt=${c.fetchedAt} from=${c.from}\n${c.text}`);
  } catch (e) {
    console.warn(`[celestrak] could not write cache ${g}:`, e instanceof Error ? e.message : e);
  }
}

async function refreshGroup(g: Group, now: number) {
  const c = cache.get(g);
  if (c && now - c.fetchedAt < MIN_FETCH_MS) return;
  if (now < blockedUntil) return;
  if (now - (lastAttempt.get(g) ?? 0) < RETRY_MS) return;
  lastAttempt.set(g, now);
  try {
    const r = await getRaw(`${GP}?GROUP=${g}&FORMAT=tle`, 30_000, 'text/plain');
    if (r.status === 403 || r.status === 404) {
      blockedUntil = now + BLOCK_MS;
      blockedReason = `CelesTrak answered HTTP ${r.status} for GROUP=${g}; requests stopped for 24 h`;
      console.warn(`[celestrak] ${blockedReason}`);
      return;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (!parseTle(text).length) throw new Error('no TLEs in response');
    const n: Cached = { fetchedAt: now, text, from: 'celestrak' };
    cache.set(g, n);
    saveDisk(g, n);
    blockedReason = null;
  } catch (e) {
    console.warn(`[celestrak] GROUP=${g}: ${e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : e}`);
  }
}

/** ISS elements from wheretheiss.at when CelesTrak has never been reachable. */
async function refreshIssFallback(now: number) {
  const c = cache.get('iss');
  if (c && now - c.fetchedAt < MIN_FETCH_MS) return;
  if (now - (lastAttempt.get('iss') ?? 0) < RETRY_MS) return;
  lastAttempt.set('iss', now);
  try {
    const r = await getRaw('https://api.wheretheiss.at/v1/satellites/25544/tles');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j: any = await r.json();
    const l1 = str(j?.line1), l2 = str(j?.line2);
    if (!l1 || !l2) throw new Error('no TLE in response');
    const n: Cached = { fetchedAt: now, text: `${str(j.header) ?? 'ISS (ZARYA)'}\n${l1}\n${l2}\n`, from: 'wheretheiss.at' };
    cache.set('iss', n);
    saveDisk('iss', n);
  } catch (e) {
    console.warn(`[celestrak] ISS fallback: ${e instanceof Error ? e.message : e}`);
  }
}

export function buildSpace(entries: [string, Cached][], blocked: string | null): SpaceData {
  const seen = new Set<number>();
  const sats: SpaceData['sats'] = [];
  const sources: SpaceData['sources'] = [];
  // stations first so the ISS keeps its "stations" record; then visual; the fallback only if the ISS is missing
  const order = ['stations', 'visual', 'iss'];
  for (const [g, c] of [...entries].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))) {
    let count = 0;
    for (const t of parseTle(c.text)) {
      if (seen.has(t.norad)) continue;
      if (g === 'stations' && !KEEP_STATIONS.has(t.norad)) continue;
      if (g === 'iss' && t.norad !== ISS) continue;
      seen.add(t.norad);
      sats.push({ ...t, group: g as Group | 'iss' });
      count++;
    }
    if (count) sources.push({ group: g, fetchedAt: c.fetchedAt, from: c.from, count });
  }
  return { sats, sources, blocked };
}

const celestrak: Connector<SpaceData> = {
  id: 'celestrak',
  intervalMs: 15 * 60_000, // wakes every 15 min; downloads only when the 2-h cache is due
  attribution: 'Orbital elements: CelesTrak (T.S. Kelso); positions computed with satellite.js (SGP4)',
  async fetch() {
    if (!loaded) loadDisk();
    const now = Date.now();
    for (const g of GROUPS) await refreshGroup(g, now);
    const haveIss = [...cache.entries()].some(([g, c]) => g !== 'iss' && parseTle(c.text).some((t) => t.norad === ISS));
    if (!haveIss) await refreshIssFallback(now);
    const entries = [...cache.entries()].filter(([g]) => g !== 'iss' || !haveIss);
    const d = buildSpace(entries, now < blockedUntil ? blockedReason : null);
    if (!d.sats.length) throw new Error(blockedReason ?? 'no orbital elements yet (CelesTrak unreachable)');
    return d;
  },
};

export default celestrak;
