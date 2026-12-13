// Shared micromobility from public GBFS feeds:
//  - Dott e-scooters, Berlin (GBFS 2.3). Licence CC BY 4.0 per the MobilityDatabase catalogue (gbfs-dott-berlin);
//    the feed itself carries no licence field.
//  - Call a Bike (Deutsche Bahn Connect), Germany-wide GBFS 2.3 bundled by MobiData BW (NVBW), filtered to Berlin.
//    MobiData BW publishes its "Bikesharing" data profile (which lists DB Call a Bike, coverage "Deutschlandweit")
//    under dl-de/by-2.0.
//  - Dott geofencing: zones where a ride may not start or end (GBFS `ride_allowed: false`), refreshed every 6 h.
//    In Berlin every such zone has `ride_through_allowed: true`, so they are no-parking zones, not no-ride zones;
//    zones with `station_parking: true` allow parking at stations (Jelbi hubs / virtual stations) only.
// Polling follows the feeds' ttl: Dott free_bike_status ttl 300 s, Call a Bike station_status/free_bike_status 240 s.
import { getJson, type Connector } from '../core/connector.ts';
import { inBerlin } from '../../../shared/geo.ts';

const DOTT = 'https://gbfs.api.ridedott.com/public/v2/berlin/gbfs.json';
const CAB = 'https://api.mobidata-bw.de/sharing/gbfs/v2/callabike/gbfs';

type Feeds = { name: string; url: string }[];
async function discover(url: string): Promise<(name: string) => string | undefined> {
  const disc = await getJson<any>(url);
  const lang = disc?.data?.en ?? disc?.data?.de ?? Object.values(disc?.data ?? {})[0];
  const feeds: Feeds = (lang as any)?.feeds ?? [];
  if (!feeds.length) throw new Error(`GBFS discovery without feeds: ${new URL(url).host}`);
  return (name) => feeds.find((f) => f.name === name)?.url;
}
const r5 = (x: number) => Math.round(x * 1e5) / 1e5;
const ok = (lon: unknown, lat: unknown): lon is number => typeof lon === 'number' && typeof lat === 'number' && inBerlin(lon, lat as number);

// ---------- Dott scooters ----------

export interface ScooterData {
  /** [lon, lat, battery % (0–100, -1 unknown), range km (-1 unknown), seconds since last report at feed time] */
  scooters: [number, number, number, number, number][];
  total: number;
  lastUpdated: number; // feed last_updated, ms
}

export function normalizeDottScooters(fbs: any): ScooterData {
  const bikes: any[] = fbs?.data?.bikes;
  if (!Array.isArray(bikes)) throw new Error('Dott: free_bike_status without bikes');
  const lu = typeof fbs.last_updated === 'number' ? fbs.last_updated : Date.now() / 1000;
  const scooters: ScooterData['scooters'] = [];
  for (const b of bikes) {
    if (b.is_disabled || b.is_reserved || !ok(b.lon, b.lat)) continue;
    const pct = typeof b.current_fuel_percent === 'number' ? Math.round(b.current_fuel_percent * 100) : -1;
    const km = typeof b.current_range_meters === 'number' ? Math.round(b.current_range_meters / 100) / 10 : -1;
    const age = typeof b.last_reported === 'number' ? Math.max(0, Math.round(lu - b.last_reported)) : -1;
    scooters.push([r5(b.lon), r5(b.lat), pct, km, age]);
  }
  return { scooters, total: scooters.length, lastUpdated: lu * 1000 };
}

export const dottScooters: Connector<ScooterData> = {
  id: 'dott-scooters',
  intervalMs: 300_000,
  attribution: 'E-scooters: Dott Berlin (GBFS, CC BY 4.0)',
  async fetch() {
    const url = await discover(DOTT);
    const fbs = url('free_bike_status');
    if (!fbs) throw new Error('Dott: no free_bike_status feed');
    return normalizeDottScooters(await getJson<any>(fbs, 30_000));
  },
};

// ---------- Dott no-ride zones ----------

export interface ZoneData {
  /** Each zone: rings as flat [lon, lat, lon, lat, ...] arrays (first ring outer, then holes). */
  noParking: number[][][]; // rides can't end (or start) here
  hubsOnly: number[][][]; // rides can end only at a station / hub here
  noRideThrough: number; // zones where riding through is forbidden too (0 in Berlin at the time of writing)
  lastUpdated: number;
}

export function normalizeDottZones(gz: any): ZoneData {
  const feats: any[] = gz?.data?.geofencing_zones?.features;
  if (!Array.isArray(feats)) throw new Error('Dott: geofencing_zones without features');
  const noParking: ZoneData['noParking'] = [];
  const hubsOnly: ZoneData['hubsOnly'] = [];
  let noRideThrough = 0;
  for (const f of feats) {
    const rules: any[] = f?.properties?.rules ?? [];
    if (!rules.length || !rules.every((r) => r.ride_allowed === false)) continue;
    if (rules.some((r) => r.ride_through_allowed === false)) noRideThrough++;
    const target = rules.every((r) => r.station_parking === true) ? hubsOnly : noParking;
    const g = f.geometry;
    const polys: number[][][][] = g?.type === 'MultiPolygon' ? g.coordinates : g?.type === 'Polygon' ? [g.coordinates] : [];
    for (const poly of polys) {
      const rings = poly.map((ring) => {
        const flat: number[] = [];
        let pl = NaN, pa = NaN;
        for (const [lon, lat] of ring) {
          const x = r5(lon), y = r5(lat);
          if (x === pl && y === pa) continue; // duplicate after rounding
          flat.push(x, y); pl = x; pa = y;
        }
        return flat;
      }).filter((r) => r.length >= 8);
      if (!rings.length) continue;
      if (!inBerlin(rings[0][0], rings[0][1])) continue;
      target.push(rings);
    }
  }
  return { noParking, hubsOnly, noRideThrough, lastUpdated: (typeof gz.last_updated === 'number' ? gz.last_updated : Date.now() / 1000) * 1000 };
}

export const dottZones: Connector<ZoneData> = {
  id: 'dott-zones',
  intervalMs: 6 * 3600_000,
  attribution: 'E-scooter parking zones: Dott Berlin (GBFS geofencing, CC BY 4.0)',
  async fetch() {
    const url = await discover(DOTT);
    const g = url('geofencing_zones');
    if (!g) throw new Error('Dott: no geofencing_zones feed');
    return normalizeDottZones(await getJson<any>(g, 30_000));
  },
};

// ---------- Call a Bike ----------

export interface CabData {
  /** [lon, lat, bikesAvailable, docksAvailable, name] */
  stations: [number, number, number, number, string][];
  /** free-floating bikes (not at a station): [lon, lat] */
  free: [number, number][];
  totals: { stations: number; bikesAtStations: number; freeBikes: number };
  lastUpdated: number;
}

export function normalizeCallABike(info: any, status: any, fbs: any): CabData {
  const st = new Map<string, any>((status?.data?.stations ?? []).map((s: any) => [s.station_id, s]));
  const stations: CabData['stations'] = [];
  let bikesAtStations = 0;
  for (const s of info?.data?.stations ?? []) {
    if (!ok(s.lon, s.lat)) continue;
    const x = st.get(s.station_id);
    if (!x || x.is_installed === false || x.is_renting === false) continue;
    const bikes = x.num_bikes_available ?? 0;
    bikesAtStations += bikes;
    stations.push([r5(s.lon), r5(s.lat), bikes, x.num_docks_available ?? 0, String(s.name ?? '').trim()]);
  }
  const free: CabData['free'] = [];
  for (const b of fbs?.data?.bikes ?? []) {
    if (b.station_id || b.is_disabled || b.is_reserved || !ok(b.lon, b.lat)) continue;
    free.push([r5(b.lon), r5(b.lat)]);
  }
  const lu = Math.max(status?.last_updated ?? 0, fbs?.last_updated ?? 0) || Date.now() / 1000;
  return { stations, free, totals: { stations: stations.length, bikesAtStations, freeBikes: free.length }, lastUpdated: lu * 1000 };
}

let cabInfo: { at: number; data: any } | null = null;
export const callABike: Connector<CabData> = {
  id: 'callabike',
  intervalMs: 240_000,
  attribution: 'Call a Bike: Deutsche Bahn Connect GmbH, via MobiData BW (GBFS, dl-de/by-2.0)',
  async fetch() {
    const url = await discover(CAB);
    // station_information has ttl 86,400 s: refresh it every 6 h only
    const infoP = cabInfo && Date.now() - cabInfo.at < 6 * 3600_000 ? Promise.resolve(cabInfo.data) : getJson<any>(url('station_information')!, 30_000);
    const [info, status, fbs] = await Promise.all([infoP, getJson<any>(url('station_status')!, 30_000), getJson<any>(url('free_bike_status')!, 30_000)]);
    if (info !== cabInfo?.data) cabInfo = { at: Date.now(), data: info };
    return normalizeCallABike(info, status, fbs);
  },
};

export default [dottScooters, dottZones, callABike];
