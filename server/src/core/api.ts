// The JSON API, shared by the Node dev server (server/src/main.ts) and the Cloudflare Durable Object (cf/hub.ts).
// Pure: given the connector states, answer a GET path with a status, a JSON body and a cache lifetime.
import { isStale, statusOf, type ConnectorState } from './connector.ts';
import { encodeRtWindow, encodeTrip, type RTData } from '../../../shared/rt.ts';

export interface TransitInfo {
  status: 'loading' | 'building' | 'ready' | 'error';
  error: string | null;
  /** Build time of the transit index (ms epoch) */
  built: number | null;
  /** Where the browser downloads the index from */
  indexUrl: string;
}

export interface ApiContext {
  states: Map<string, ConnectorState>;
  transit: TransitInfo;
}

export interface ApiResponse {
  status: number;
  /** Serialized JSON */
  body: string;
  /** Seconds a browser/CDN may cache it (0 = no-store) */
  maxAge: number;
}

export const STATIC_CREDITS = [
  'Base map: © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles',
  'Traffic cars: simulated (no open per-vehicle data), placed by DTVw volumes × time of day and moving at the live VIZ speeds; roads © OpenStreetMap contributors',
  'Trees: Baumbestand Berlin, Geoportal Berlin (gdi.berlin.de), Datenlizenz Deutschland – Zero – 2.0',
  '3D buildings (Mitte pilot): 3D-Gebäudemodelle LoD2, Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen Berlin (gdi.berlin.de), Datenlizenz Deutschland – Zero – 2.0',
  'Live vehicle movements: BVG / VBB HAFAS via transport.rest (v6.bvg.transport.rest, derhuerst)',
  'Viewpoint opening hours: © OpenStreetMap contributors (ODbL), indicative only',
  'Berlin Wall memorials: © OpenStreetMap contributors (ODbL), via Overpass API; descriptions: Wikipedia (CC BY-SA 4.0)',
  'Berlin sectors 1945–1990: merged from Geoportal Berlin ALKIS Ortsteile (gdi.berlin.de, dl-de/zero-2.0); sector history: Wikipedia (CC BY-SA 4.0)',
  'Border crossings 1961–1989: positions Wikidata (CC0) and OpenStreetMap (ODbL); facts: Wikipedia “Berlin border crossings” (CC BY-SA 4.0)',
  'Surviving Wall pieces: © OpenStreetMap contributors (ODbL), via Overpass API; photos: Wikimedia Commons (author and licence on each photo)',
  'Landmark photos: Wikimedia Commons (main image from Wikidata); each photo shows its author and licence (CC0, public domain, CC BY, CC BY-SA or Free Art License) and links its file page',
  'Aerial photos 1953: Geoportal Berlin / Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen, “Luftbilder 1953, Maßstab 1:22 000” (dl-de/zero-2.0)',
  'Concept: inspired by Living DC (asbadatala) and Living Boston (Philip Anderson)',
];

/** The original fixed endpoints, kept so the web app's URLs don't change. Everything else is /api/feeds/<id>. */
const FIXED: Record<string, { id: string; maxAge: number }> = {
  '/api/radar': { id: 'brightsky-radar', maxAge: 60 },
  '/api/bikes': { id: 'nextbike', maxAge: 15 },
  '/api/weather': { id: 'brightsky-weather', maxAge: 60 },
  '/api/clouds': { id: 'openmeteo-clouds', maxAge: 300 },
};
const CORE_IDS = new Set([...Object.values(FIXED).map((f) => f.id), 'vbb-gtfsrt']);
export const isCoreConnector = (id: string) => CORE_IDS.has(id);

function meta(s: ConnectorState | undefined) {
  if (!s) return { updated: null, stale: true, error: 'disabled' };
  return { updated: s.updated, stale: isStale(s), error: s.lastError };
}

// Serializing the big payloads (food: ~1.5 MB) once per update rather than once per request.
const memo = new Map<string, { updated: number | null; error: string | null; minute: number; body: string }>();
function memoized(key: string, s: ConnectorState | undefined, make: () => unknown, perMinute = false): string {
  const minute = perMinute ? Math.floor(Date.now() / 60_000) : 0;
  const hit = memo.get(key);
  if (hit && s && hit.updated === s.updated && hit.error === s.lastError && hit.minute === minute) return hit.body;
  const body = JSON.stringify(make());
  if (s) memo.set(key, { updated: s.updated, error: s.lastError, minute, body });
  return body;
}

/** decodeURIComponent that returns null for a malformed escape (an error would turn a bad URL into a 500). */
function decode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

const json = (status: number, body: unknown, maxAge = 0): ApiResponse => ({ status, body: JSON.stringify(body), maxAge });

export function handleApi(pathname: string, ctx: ApiContext): ApiResponse {
  const { states, transit } = ctx;
  if (pathname === '/api/status') {
    const st = [...states.values()];
    return json(200, { connectors: statusOf(st), transit, credits: [...new Set([...st.map((s) => s.attribution), ...STATIC_CREDITS])] });
  }
  const fixed = FIXED[pathname];
  if (fixed) {
    const s = states.get(fixed.id);
    return { status: 200, body: memoized(pathname, s, () => ({ ...meta(s), data: s?.data ?? null })), maxAge: fixed.maxAge };
  }
  if (pathname === '/api/transit/rt') {
    const s = states.get('vbb-gtfsrt') as ConnectorState<RTData> | undefined;
    const body = memoized(pathname, s, () => ({
      ...meta(s),
      transit,
      trips: s?.data?.trips.size ?? 0,
      rt: s?.data ? encodeRtWindow(s.data, Math.floor(Date.now() / 1000)) : null,
    }), true);
    return { status: 200, body, maxAge: 10 };
  }
  if (pathname.startsWith('/api/transit/rt/trip/')) {
    const s = states.get('vbb-gtfsrt') as ConnectorState<RTData> | undefined;
    const key = decode(pathname.slice('/api/transit/rt/trip/'.length));
    if (key === null) return json(400, { error: 'bad trip key' });
    return json(200, { ...meta(s), trip: s?.data ? encodeTrip(s.data, key) : null }, 10);
  }
  if (pathname.startsWith('/api/feeds/')) {
    const id = decode(pathname.slice('/api/feeds/'.length));
    const s = id === null ? undefined : states.get(id);
    if (!s || id === null || isCoreConnector(id)) return json(404, { error: 'unknown feed' });
    const maxAge = Math.min(300, Math.max(5, Math.round(s.intervalMs / 4000)));
    return { status: 200, body: memoized(pathname, s, () => ({ ...meta(s), data: s.data ?? null })), maxAge };
  }
  return json(404, { error: 'not found' });
}
