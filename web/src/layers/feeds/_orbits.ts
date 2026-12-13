// Orbit maths for the Space layer: SGP4 propagation (satellite.js), look angles from Berlin, sunlight/visibility and
// pass prediction. Pure functions (no DOM), so they run in tests too.
import { degreesLat, degreesLong, ecfToLookAngles, eciToEcf, eciToGeodetic, gstime, jday, propagate, shadowFraction, sunPos, twoline2satrec, type SatRec } from 'satellite.js';
import { sunPosition } from '../../map/sun.ts';

const RAD = Math.PI / 180;
export const OBSERVER = { lat: 52.52, lon: 13.405, heightKm: 0.04 };
const OBS_GD = { latitude: OBSERVER.lat * RAD, longitude: OBSERVER.lon * RAD, height: OBSERVER.heightKm };

export interface Look {
  az: number; // degrees from north, clockwise
  el: number; // degrees above the horizon
  rangeKm: number;
  lat: number; // sub-satellite point
  lon: number;
  altKm: number;
  speedKmh: number; // inertial speed
  sunlit: boolean; // satellite outside the Earth's shadow
}

export function satrecOf(line1: string, line2: string): SatRec | null {
  try {
    const s = twoline2satrec(line1, line2);
    return s.error ? null : s;
  } catch {
    return null;
  }
}

/** TLE epoch as a Date (from satrec.jdsatepoch). */
export function epochOf(s: SatRec): Date {
  return new Date((s.jdsatepoch - 2440587.5) * 86400000);
}

export function look(s: SatRec, date: Date, withSun = true): Look | null {
  const pv = propagate(s, date);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
  const gmst = gstime(date);
  const ecf = eciToEcf(pv.position, gmst);
  const la = ecfToLookAngles(OBS_GD, ecf);
  const gd = eciToGeodetic(pv.position, gmst);
  const v = pv.velocity;
  let sunlit = true;
  if (withSun) {
    try { sunlit = shadowFraction(sunPos(jday(date)).rsun, pv.position) < 0.5; } catch { sunlit = true; }
  }
  return {
    az: ((la.azimuth / RAD) % 360 + 360) % 360,
    el: la.elevation / RAD,
    rangeKm: la.rangeSat,
    lat: degreesLat(gd.latitude),
    lon: degreesLong(gd.longitude),
    altKm: gd.height,
    speedKmh: v && typeof v !== 'boolean' ? Math.hypot(v.x, v.y, v.z) * 3600 : NaN,
    sunlit,
  };
}

/** Elevation only (fast path for pass search). */
function elevation(s: SatRec, ms: number): number {
  const d = new Date(ms);
  const pv = propagate(s, d);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return -90;
  return ecfToLookAngles(OBS_GD, eciToEcf(pv.position, gstime(d))).elevation / RAD;
}

export interface Pass {
  rise: number; // ms epoch, elevation crosses 0°
  set: number;
  max: number; // ms epoch of the highest point
  maxEl: number; // degrees
  maxAz: number;
  riseAz: number;
  setAz: number;
  /** Visible to the naked eye at some point: satellite sunlit while the sun is ≥ 6° below the horizon and el ≥ 10°. */
  visible: boolean;
}

/** Refine the time where elevation crosses 0° between a (below) and b (above), or the reverse. */
function crossing(s: SatRec, a: number, b: number): number {
  let ea = elevation(s, a);
  for (let k = 0; k < 18; k++) {
    const m = (a + b) / 2, em = elevation(s, m);
    if ((em > 0) === (ea > 0)) { a = m; ea = em; } else b = m;
  }
  return (a + b) / 2;
}

/**
 * Next pass over Berlin whose maximum elevation is at least `minEl`, starting at `fromMs` (a pass already in progress
 * counts). Searches up to `hours` ahead in 30-s steps (LEO passes last 5–10 min).
 */
export function nextPass(s: SatRec, fromMs: number, minEl = 10, hours = 48): Pass | null {
  const STEP = 30_000;
  const end = fromMs + hours * 3_600_000;
  let t = fromMs;
  // If we are inside a pass, walk back to its rise.
  if (elevation(s, t) > 0) {
    let b = t;
    while (elevation(s, b - STEP) > 0 && fromMs - b < 30 * 60_000) b -= STEP;
    t = crossing(s, b - STEP, b) - 1000;
  }
  let prevEl = elevation(s, t);
  for (; t < end; t += STEP) {
    const el = elevation(s, t + STEP);
    if (prevEl <= 0 && el > 0) {
      const rise = crossing(s, t, t + STEP);
      let u = t + STEP, maxEl = el, maxT = u;
      while (elevation(s, u + STEP) > 0 && u - rise < 30 * 60_000) {
        u += STEP;
        const e = elevation(s, u);
        if (e > maxEl) { maxEl = e; maxT = u; }
      }
      const set = crossing(s, u, u + STEP);
      // refine the maximum around maxT
      for (let k = -STEP; k <= STEP; k += 2000) { const e = elevation(s, maxT + k); if (e > maxEl) { maxEl = e; maxT = maxT + k; } }
      if (maxEl >= minEl && set > fromMs) {
        let visible = false;
        for (let q = rise; q <= set; q += 20_000) {
          const l = look(s, new Date(q));
          if (l && l.el >= 10 && l.sunlit && sunPosition(new Date(q)).altitude <= -6) { visible = true; break; }
        }
        const a = look(s, new Date(rise), false), m = look(s, new Date(maxT), false), z = look(s, new Date(set), false);
        return { rise, set, max: maxT, maxEl, maxAz: m?.az ?? 0, riseAz: a?.az ?? 0, setAz: z?.az ?? 0, visible };
      }
      t = u;
      prevEl = -1;
      continue;
    }
    prevEl = el;
  }
  return null;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (az: number) => COMPASS[Math.round(((az % 360) + 360) % 360 / 22.5) % 16];
