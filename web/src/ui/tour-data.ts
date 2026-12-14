// Pure helpers for the guided tours and viewpoints (ui/tours.ts, layers/feeds/viewpoints.ts): sunrise/sunset and
// golden hour from the real sun position (map/sun.ts, the same code that lights the map), and "how to get to the next
// stop" from the transit search results (stations near each stop, the lines serving them, the line's stop order).
// (Lives in ui/, not web/src/data/: `data/` is git-ignored.)
import { sunPosition } from '../map/sun.ts';
import { distM } from '../../../shared/geo.ts';
import type { Departure, LineResult, StationHit, LineRef } from '../../../shared/transit-search.ts';
import type { Mode } from '../../../shared/transit.ts';

export { TOURS, VIEWPOINTS, shortBlurb, type Tour, type TourStop, type Viewpoint, type WikiPage, type TourWikiData } from '../../../shared/tours.ts';

// ---------------------------------------------------------------------------------------------------------------------
// Sun

/** Sunrise/sunset: the sun's upper limb on the horizon, with refraction. */
const H_RISE = -0.833;
/** Golden hour: the sun lower than 6° (photographers' rule of thumb), down to the end of civil twilight. */
const H_GOLD = 6;
const H_CIVIL = -6;

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false });
export const hm = (t: number) => fmt.format(t);

/** Times (ms) in [from, to) where the sun's altitude crosses `h`, with the direction. Bisection on a 10-min scan. */
export function crossings(from: number, to: number, h: number, lat: number, lon: number): { t: number; rising: boolean }[] {
  const alt = (t: number) => sunPosition(new Date(t), lat, lon).altitude - h;
  const out: { t: number; rising: boolean }[] = [];
  const step = 10 * 60_000;
  let t0 = from, a0 = alt(t0);
  for (let t1 = from + step; t0 < to; t1 += step) {
    const a1 = alt(t1);
    if ((a0 < 0) !== (a1 < 0)) {
      let lo = t0, hi = t1, alo = a0;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2, am = alt(mid);
        if ((am < 0) === (alo < 0)) { lo = mid; alo = am; } else hi = mid;
      }
      const t = Math.round((lo + hi) / 2);
      if (t >= from && t < to) out.push({ t, rising: a1 > a0 });
    }
    t0 = t1; a0 = a1;
  }
  return out;
}

export type SunPhase = 'day' | 'golden' | 'twilight' | 'night';
export interface SunStatus {
  phase: SunPhase;
  /** "Sunset in 23 min", "Golden hour now", "Sunrise 08:12" */
  headline: string;
  /** Second line, e.g. "Sunset 15:54 · golden hour from 15:12" */
  detail: string;
  altitude: number;
  nextSunrise: number | null;
  nextSunset: number | null;
}

const inMin = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60), mm = m % 60;
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
};

/** What the sun is doing now at a place, in words. */
export function sunStatus(now: number, lat = 52.52, lon = 13.405): SunStatus {
  const alt = sunPosition(new Date(now), lat, lon).altitude;
  const day = 36 * 3600_000;
  const rise = crossings(now - day, now + day, H_RISE, lat, lon);
  const gold = crossings(now - day, now + day, H_GOLD, lat, lon);
  const next = (xs: { t: number; rising: boolean }[], rising: boolean) => xs.find((x) => x.t > now && x.rising === rising)?.t ?? null;
  const prev = (xs: { t: number; rising: boolean }[], rising: boolean) => [...xs].reverse().find((x) => x.t <= now && x.rising === rising)?.t ?? null;
  const nextSunrise = next(rise, true), nextSunset = next(rise, false);
  const lastSunset = prev(rise, false), lastSunrise = prev(rise, true);
  const setting = alt < sunPosition(new Date(now - 60_000), lat, lon).altitude;
  const base = { altitude: alt, nextSunrise, nextSunset };

  if (alt >= H_GOLD) {
    const goldFrom = next(gold, false);
    if (!nextSunset) return { ...base, phase: 'day', headline: 'Sun up', detail: goldFrom ? `Golden hour from ${hm(goldFrom)}` : '' };
    return { ...base, phase: 'day', headline: `Sunset in ${inMin(nextSunset - now)}`, detail: `Sunset ${hm(nextSunset)}${goldFrom ? ` · golden hour from ${hm(goldFrom)}` : ''}` };
  }
  if (alt >= H_RISE) {
    if (setting && nextSunset) return { ...base, phase: 'golden', headline: 'Golden hour now', detail: `Sunset in ${inMin(nextSunset - now)} (${hm(nextSunset)})` };
    return { ...base, phase: 'golden', headline: 'Golden hour now', detail: lastSunrise ? `Sunrise was ${hm(lastSunrise)}` : 'Morning light' };
  }
  if (alt >= H_CIVIL) {
    if (setting) return { ...base, phase: 'twilight', headline: 'Twilight now', detail: lastSunset ? `Sunset was ${hm(lastSunset)}` : '' };
    return { ...base, phase: 'twilight', headline: nextSunrise ? `Sunrise in ${inMin(nextSunrise - now)}` : 'Dawn', detail: nextSunrise ? `Sunrise ${hm(nextSunrise)}` : '' };
  }
  if (!nextSunrise) return { ...base, phase: 'night', headline: 'Night', detail: lastSunset ? `Sunset was ${hm(lastSunset)}` : '' };
  return { ...base, phase: 'night', headline: `Sunrise in ${inMin(nextSunrise - now)}`, detail: `Sunrise ${hm(nextSunrise)}${lastSunset ? ` · sunset was ${hm(lastSunset)}` : ''}` };
}

// ---------------------------------------------------------------------------------------------------------------------
// Getting to the next stop

const WALK_M_PER_MIN = 80;
/** Streets are not straight lines: walking distance ≈ 1.3 × straight-line distance. */
const DETOUR = 1.3;
export const walkMin = (m: number) => Math.max(1, Math.round((m * DETOUR) / WALK_M_PER_MIN));

const SPEED: Record<Mode, number> = { ubahn: 500, sbahn: 600, rail: 800, tram: 300, bus: 250, ferry: 200 }; // m/min incl. stops
const WAIT: Record<Mode, number> = { ubahn: 2.5, sbahn: 3.5, rail: 8, tram: 4, bus: 5, ferry: 10 };

export interface Ride {
  line: LineRef;
  from: StationHit;
  to: StationHit;
  /** straight-line metres from the stop to `from`, and from `to` to the next stop */
  walkFrom: number;
  walkTo: number;
  /** rough door-to-door minutes, for ranking */
  minutes: number;
}

/** Direct rides (no change) from a station near this stop to a station near the next one, best first (one per line). */
export function rankRides(nearA: StationHit[], nearB: StationHit[], maxWalk = 700): Ride[] {
  const best = new Map<string, Ride>();
  for (const a of nearA) {
    const wa = a.dist ?? 0;
    if (wa > maxWalk) continue;
    for (const b of nearB) {
      const wb = b.dist ?? 0;
      if (wb > maxWalk || a.id === b.id) continue;
      const ride = distM(a.lon, a.lat, b.lon, b.lat);
      if (ride < 300) continue;
      const bKeys = new Set(b.lines.map((l) => l.key));
      for (const l of a.lines) {
        if (!bKeys.has(l.key)) continue;
        const repl = /^[SU]\d/.test(l.name) && l.mode === 'bus';
        const minutes = walkMin(wa) + walkMin(wb) + WAIT[l.mode] + (ride * 1.15) / SPEED[l.mode] + (repl ? 10 : 0);
        const cur = best.get(l.key);
        if (!cur || minutes < cur.minutes) best.set(l.key, { line: l, from: a, to: b, walkFrom: wa, walkTo: wb, minutes });
      }
    }
  }
  return [...best.values()].sort((x, y) => x.minutes - y.minutes);
}

/** The direction of a line that runs from station `fromId` to `toId`: the stops in between and where it goes after. */
export function directionFor(line: LineResult, fromId: number, toId: number): { dir: number; stops: number; headsign: string; beyond: string[] } | null {
  for (let d = 0; d < line.directions.length; d++) {
    const st = line.directions[d].stops;
    const i = st.findIndex((s) => s.station === fromId);
    const j = st.findIndex((s, k) => k > i && s.station === toId);
    if (i >= 0 && j > i) return { dir: d, stops: j - i, headsign: line.directions[d].headsign, beyond: st.slice(j).map((s) => s.name) };
  }
  return null;
}

/** Fold case, umlauts and the "S+U"/"U"/"S"/"Bhf" decorations of VBB stop names and headsigns. */
export function normName(s: string): string {
  return s.toLowerCase()
    .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
    .replace(/\((berlin|bln)\)/g, '').replace(/\b(s\+u|s|u|bhf|bahnhof)\b\.?/g, '')
    .replace(/str\.|strasse/g, 'str').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** The next departure of a line towards any of the given destinations (the terminus or a stop after the next tour stop);
 *  falls back to the line's next departure in any direction when `heads` is empty. */
export function nextDeparture(deps: Departure[], lineKey: string, heads: string[], nowS: number): Departure | null {
  const want = heads.map(normName).filter(Boolean);
  const ok = (d: Departure) => {
    if (d.line.key !== lineKey || d.canceled || (d.p ?? d.t) < nowS - 30) return false;
    if (!want.length) return true;
    const h = normName(d.headsign);
    return want.some((w) => h === w || h.includes(w) || w.includes(h));
  };
  return deps.find(ok) ?? null;
}
