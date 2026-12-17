// Bike share: nextbike Berlin (GBFS 2.x, network "bn").
import { getJson, type Connector } from '../core/connector.ts';
import { inBerlin } from '../../../shared/geo.ts';

const DISCOVERY = 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json';

export interface BikeData {
  /** [lon, lat, bikesAvailable, docksAvailable, capacity, name] */
  stations: [number, number, number, number, number, string][];
  /** Free-floating bikes not at a station: [lon, lat] */
  free: [number, number][];
  totals: { stations: number; bikesAtStations: number; freeBikes: number };
  lastUpdated: number; // feed's own timestamp, ms
}

/** The discovery file only lists feed URLs; it is read once a day, not on every poll. */
let feedList: { at: number; feeds: { name: string; url: string }[] } | null = null;
const DISCOVERY_MS = 24 * 3600_000;

export const nextbike: Connector<BikeData> = {
  id: 'nextbike',
  // Dock counts change slowly; every 5 minutes is plenty for a map (was every minute, with the discovery file each time).
  intervalMs: 5 * 60_000,
  attribution: 'Bike share: nextbike Berlin (GBFS, CC0 1.0)',
  async fetch() {
    if (!feedList || Date.now() - feedList.at > DISCOVERY_MS) {
      const disc = await getJson<any>(DISCOVERY);
      feedList = { at: Date.now(), feeds: (disc.data.en ?? disc.data.de ?? Object.values(disc.data)[0]).feeds };
    }
    const feeds = feedList.feeds;
    const url = (n: string) => feeds.find((f) => f.name === n)?.url;
    const [info, status, free] = await Promise.all([
      getJson<any>(url('station_information')!),
      getJson<any>(url('station_status')!),
      url('free_bike_status') ? getJson<any>(url('free_bike_status')!) : Promise.resolve(null),
    ]).catch((e) => { feedList = null; /* the feed URLs may have moved: read the discovery file again next time */ throw e; });
    const st = new Map<string, any>(status.data.stations.map((s: any) => [s.station_id, s]));
    const stations: BikeData['stations'] = [];
    let bikesAtStations = 0;
    for (const s of info.data.stations) {
      if (!inBerlin(s.lon, s.lat)) continue;
      const x = st.get(s.station_id);
      if (!x || x.is_installed === false) continue;
      const bikes = x.num_bikes_available ?? 0;
      bikesAtStations += bikes;
      stations.push([+s.lon.toFixed(6), +s.lat.toFixed(6), bikes, x.num_docks_available ?? 0, s.capacity ?? 0, String(s.name ?? '')]);
    }
    const freeBikes: BikeData['free'] = [];
    for (const b of free?.data?.bikes ?? []) {
      if (b.station_id || b.is_disabled || b.is_reserved) continue;
      if (inBerlin(b.lon, b.lat)) freeBikes.push([+b.lon.toFixed(6), +b.lat.toFixed(6)]);
    }
    return {
      stations,
      free: freeBikes,
      totals: { stations: stations.length, bikesAtStations, freeBikes: freeBikes.length },
      lastUpdated: (status.last_updated ?? Date.now() / 1000) * 1000,
    };
  },
};
