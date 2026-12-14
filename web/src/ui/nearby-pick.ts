// Pure helpers of the "Near me" card (ui/nearby.ts), kept DOM-free so they can be unit tested.
import { inBerlin } from '../../../shared/geo.ts';
import type { Departure, StationHit } from '../../../shared/transit-search.ts';

export type GeoError = 'denied' | 'unavailable' | 'timeout' | 'unsupported';
export interface Origin {
  lon: number;
  lat: number;
  /** 'you' = the device position; 'centre' = the map centre (no position, or outside Berlin) */
  mode: 'you' | 'centre';
  /** metres, for 'you' */
  accuracy: number | null;
  /** Why the map centre is used (null when it's the device position, or when the user asked for the centre). */
  note: string | null;
}

/** Where to look: the device position when we have one inside Berlin, else the map centre with an honest note. */
export function chooseOrigin(
  pos: { lon: number; lat: number; accuracy?: number } | null,
  err: GeoError | null,
  centre: { lon: number; lat: number },
): Origin {
  if (pos && inBerlin(pos.lon, pos.lat)) return { lon: pos.lon, lat: pos.lat, mode: 'you', accuracy: pos.accuracy ?? null, note: null };
  const note = pos ? 'You seem to be outside Berlin, so this shows what’s near the map centre.'
    : err === 'denied' ? 'Location access is off, so this shows what’s near the map centre.'
    : err === 'unsupported' ? 'This browser can’t share your location, so this shows what’s near the map centre.'
    : err ? 'Your location isn’t available right now, so this shows what’s near the map centre.'
    : null;
  return { lon: centre.lon, lat: centre.lat, mode: 'centre', accuracy: null, note };
}

const RAIL = new Set(['ubahn', 'sbahn', 'rail']);

/**
 * The nearest `n` stations; if none of them has U-Bahn, S-Bahn or regional trains but one is in the list (≤ 1.5 km,
 * from the worker's nearest-stations search), the last slot goes to the nearest such station.
 */
export function pickStations(hits: StationHit[], n = 3): StationHit[] {
  const byDist = [...hits].sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0));
  const out = byDist.slice(0, n);
  if (out.some((s) => s.modes.some((m) => RAIL.has(m)))) return out;
  const rail = byDist.slice(n).find((s) => s.modes.some((m) => RAIL.has(m)));
  if (rail && out.length) out[out.length - 1] = rail;
  return out;
}

/** The next `n` departures that haven't left yet (predicted time if live), cancelled ones skipped. */
export function nextDepartures(deps: Departure[], nowSec: number, n = 3): Departure[] {
  return deps.filter((d) => !d.canceled && (d.p ?? d.t) >= nowSec - 20).sort((a, b) => (a.p ?? a.t) - (b.p ?? b.t)).slice(0, n);
}

/** "80 m · 1 min", "1.2 km · 15 min" (walking at ~4.8 km/h). */
export function fmtDist(m: number): string {
  const d = m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
  return `${d} · ${Math.max(1, Math.round(m / 80))} min`;
}
