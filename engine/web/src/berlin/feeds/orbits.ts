// Satellite passes over Berlin from CelesTrak elements, propagated in the browser with SGP4 (satellite.js), as the
// classic app does (web/src/layers/feeds/_orbits.ts; copied, not imported, so the engine does not depend on it).
import { ecfToLookAngles, eciToEcf, gstime, jday, propagate, shadowFraction, sunPos, twoline2satrec, type SatRec } from 'satellite.js';

const RAD = Math.PI / 180;
export const OBSERVER = { lat: 52.52, lon: 13.405, heightKm: 0.04 };
const OBS_GD = { latitude: OBSERVER.lat * RAD, longitude: OBSERVER.lon * RAD, height: OBSERVER.heightKm };

export function satrecOf(line1: string, line2: string): SatRec | null {
  try { const s = twoline2satrec(line1, line2); return s.error ? null : s; } catch { return null; }
}

/** Sun altitude above Berlin's horizon in degrees (low-precision solar position, plenty for twilight). */
export function sunAltitude(ms: number, lat = OBSERVER.lat, lon = OBSERVER.lon): number {
  const d = ms / 86400000 + 2440587.5 - 2451545.0, L = (280.46 + 0.9856474 * d) % 360, g = ((357.528 + 0.9856003 * d) % 360) * RAD;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, eps = (23.439 - 0.0000004 * d) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)), dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24, ha = (gmst * 15 + lon) * RAD - ra, phi = lat * RAD;
  return Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha)) / RAD;
}

interface LookAt { az: number; el: number; sunlit: boolean }
function lookAt(s: SatRec, ms: number, withSun: boolean): LookAt | null {
  const date = new Date(ms), pv = propagate(s, date);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
  const la = ecfToLookAngles(OBS_GD, eciToEcf(pv.position, gstime(date)));
  let sunlit = true;
  if (withSun) { try { sunlit = shadowFraction(sunPos(jday(date)).rsun, pv.position) < 0.5; } catch { sunlit = true; } }
  return { az: (((la.azimuth / RAD) % 360) + 360) % 360, el: la.elevation / RAD, sunlit };
}
const elevation = (s: SatRec, ms: number) => lookAt(s, ms, false)?.el ?? -90;

export interface Pass { rise: number; set: number; max: number; maxEl: number; riseAz: number; maxAz: number; setAz: number; visible: boolean }

function crossing(s: SatRec, a: number, b: number): number {
  let ea = elevation(s, a);
  for (let k = 0; k < 18; k++) { const m = (a + b) / 2, em = elevation(s, m); if ((em > 0) === (ea > 0)) { a = m; ea = em; } else b = m; }
  return (a + b) / 2;
}

/** Every pass over Berlin with a highest point of at least `minEl` degrees, from `fromMs` (one in progress counts) for `hours`. */
export function passes(s: SatRec, fromMs: number, hours = 24, minEl = 10): Pass[] {
  const STEP = 30_000, end = fromMs + hours * 3600e3, out: Pass[] = [];
  let t = fromMs;
  if (elevation(s, t) > 0) { let b = t; while (elevation(s, b - STEP) > 0 && fromMs - b < 30 * 60e3) b -= STEP; t = crossing(s, b - STEP, b) - 1000; }
  let prev = elevation(s, t);
  for (; t < end; t += STEP) {
    const el = elevation(s, t + STEP);
    if (prev <= 0 && el > 0) {
      const rise = crossing(s, t, t + STEP);
      let u = t + STEP, maxEl = el, maxT = u;
      while (elevation(s, u + STEP) > 0 && u - rise < 30 * 60e3) { u += STEP; const e = elevation(s, u); if (e > maxEl) { maxEl = e; maxT = u; } }
      const set = crossing(s, u, u + STEP);
      for (let k = -STEP; k <= STEP; k += 2000) { const e = elevation(s, maxT + k); if (e > maxEl) { maxEl = e; maxT += k; } }
      if (maxEl >= minEl && set > fromMs) {
        // naked-eye visible: the satellite in sunlight, 10° up, while the sky here is dark (sun 6° below the horizon)
        let visible = false;
        for (let q = rise; q <= set && !visible; q += 20_000) { const l = lookAt(s, q, true); visible = !!l && l.el >= 10 && l.sunlit && sunAltitude(q) <= -6; }
        out.push({ rise, set, max: maxT, maxEl, riseAz: lookAt(s, rise, false)?.az ?? 0, maxAz: lookAt(s, maxT, false)?.az ?? 0, setAz: lookAt(s, set, false)?.az ?? 0, visible });
      }
      t = u; prev = -1; continue;
    }
    prev = el;
  }
  return out;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (az: number) => COMPASS[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
