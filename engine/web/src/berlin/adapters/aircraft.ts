// Aircraft around Berlin: our Worker's `adsb-aircraft` connector (adsb.lol, ODbL) → the engine's aircraft/helicopter.
// Server side: server/src/feeds/adsb-aircraft.ts. Without an adsb.lol key the Worker polls every 180 s, so between
// polls the planes are dead-reckoned here from their last reported track, speed and climb (basis "estimated"),
// for at most MAX_DR; the engine itself only extrapolates 25 s past a fix.
import type { Entity } from '../../../../shared/model.ts';
import { CITY } from '../../../../shared/city.ts';
import { defineAdapter, FT, KT, num, type AdapterContext } from '../adapter.ts';
import { distM } from '../source.ts';

/** Mirrors `Aircraft` in server/src/feeds/adsb-aircraft.ts (the engine does not import server code). */
interface Aircraft {
  hex: string; flight: string | null; reg: string | null; type: string | null; cat: string | null;
  lon: number; lat: number; ground: boolean;
  altBaro: number | null; altGeom: number | null; // ft (geometric = above the WGS84 ellipsoid)
  gs: number | null; track: number | null; heading: number | null; vrate: number | null; // kt, deg, deg, ft/min
  squawk: string | null; t: number; seen: number;
  trail: [number, number, number, number][];
}
/** Mirrors `AircraftData` in server/src/feeds/adsb-aircraft.ts. */
interface AircraftData { now: number; aircraft: Aircraft[]; keyed: boolean; intervalMs: number }

const AIRPORT = CITY.airport, GEOID = AIRPORT?.geoidM ?? 0;
/** Longest a position is dead-reckoned past its fix. */
const MAX_DR = 15 * 60e3; // when adsb.lol is over quota the Worker serves its last snapshot: keep the planes flying on it for a while
/** A plane reckoned this far (km) from the middle of Berlin has left the map: drop it. */
const MAX_KM = 75;
/** ADS-B emitter category A7 is rotorcraft. */
const isHeli = (a: Aircraft) => a.cat === 'A7';

/** metres above sea level, or undefined when not known */
function altitude(a: Aircraft): number | undefined {
  if (a.ground) return AIRPORT && distM(a.lat, a.lon, AIRPORT.lat, AIRPORT.lon) < 4000 ? AIRPORT.groundM ?? 0 : undefined;
  if (a.altGeom != null) return Math.max(0, Math.round(a.altGeom * FT - GEOID));
  if (a.altBaro != null) return Math.max(0, Math.round(a.altBaro * FT)); // standard pressure: a few tens of metres off
  return undefined;
}

export function toEntity(a: Aircraft, expires: number): Entity {
  const call = a.flight ?? undefined, speed = num(a.gs), vr = num(a.vrate);
  return {
    id: 'aircraft:' + a.hex,
    kind: isHeli(a) ? 'helicopter' : 'aircraft',
    source: 'aircraft',
    basis: 'observed',
    label: call ?? a.type ?? (isHeli(a) ? 'Helicopter' : 'Aircraft'),
    lat: a.lat, lon: a.lon, alt: altitude(a),
    heading: a.track ?? a.heading ?? undefined,
    speed: speed === undefined ? undefined : +(speed * KT).toFixed(1),
    t: a.t,
    expires,
    props: Object.fromEntries(Object.entries({
      callsign: call, type: a.type, category: a.cat, onGround: a.ground || undefined,
      vr: vr === undefined ? undefined : +((vr * FT) / 60).toFixed(1), squawk: a.squawk, via: 'adsb.lol',
    }).filter(([, v]) => v != null)),
  };
}

/** Where a plane is now, on a straight line from its last fix (great-circle effects are negligible over minutes). */
function reckon(e: Entity, now: number): Entity | null {
  const dt = (now - e.t) / 1000;
  if (e.props.onGround || dt <= 1 || dt * 1000 > MAX_DR || !e.speed || e.heading == null) return null;
  const h = (e.heading * Math.PI) / 180, d = e.speed * dt, vr = Number(e.props.vr ?? 0);
  const lat = e.lat + (Math.cos(h) * d) / 111_320, lon = e.lon + (Math.sin(h) * d) / (111_320 * Math.cos((e.lat * Math.PI) / 180));
  if (Math.hypot((lat - 52.52) * 111.32, (lon - 13.405) * 67.9) > MAX_KM) return null;
  return { ...e, lat, lon, alt: e.alt == null ? undefined : Math.max(0, Math.round(e.alt + vr * Math.min(dt, 120))), t: now, basis: 'estimated' };
}

/** The last real fixes, by id: tick() always reckons from these, never from an earlier estimate. */
const fixes = new Map<string, Entity>();
let lastTick = 0;

export default defineAdapter<[AircraftData]>({
  id: 'aircraft',
  urls: ['/api/feeds/adsb-aircraft'],
  intervalMs: 30e3, // the Worker polls adsb.lol every 15 s with a key, 180 s without; this just notices new data soon
  staleAfterMs: 10 * 60e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [] } : undefined; // the Worker answered with no data: nothing to show
    const d = f.data, keep = MAX_DR, next = new Map<string, Entity>();
    // A fix we already had (the Worker has not polled since) stays where tick() has carried it, instead of jumping back.
    const out = d.aircraft.map((a) => { const e = toEntity(a, a.t + keep); next.set(e.id, e); return fixes.get(e.id)?.t === e.t ? reckon(e, now) ?? e : e; });
    fixes.clear(); for (const [k, e] of next) fixes.set(k, e);
    return { entities: out };
  },
  tick({ now }: AdapterContext) {
    // every 5 s is enough: the engine glides between positions
    if (now - lastTick < 5000) return; lastTick = now;
    return [...fixes.values()].flatMap((e) => reckon(e, now) ?? []);
  },
  record: {
    name: 'Aircraft (ADS-B)', provider: 'adsb.lol community receivers, via the Living Berlin Worker', category: 'air', docs: 'https://api.adsb.lol/docs',
    license: 'ODbL 1.0', dataType: 'JSON (readsb)', rateLimit: 'about 500 requests a day without a key (the Worker polls every 180 s)',
    limitations: 'Between the Worker\'s polls, positions are dead-reckoned in the browser from the last reported track, speed and climb.',
  },
});
