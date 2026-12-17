// Shared bikes and e-scooters → the engine's `bikeshare` kind (layer "Bike share docks": a medallion whose ring fills
// with the share of bikes available, and a card with bikes, open docks and status).
//
// Three of our Worker's connectors (server/src/connectors/nextbike.ts, server/src/feeds/sharing.ts):
//   /api/bikes                nextbike Berlin GBFS (network "bn"): stations, plus bikes parked outside a station. CC0 1.0.
//   /api/feeds/callabike      Call a Bike (Deutsche Bahn Connect) via MobiData BW: stations + free bikes. dl-de/by-2.0.
//   /api/feeds/dott-scooters  Dott e-scooters (free-floating, ~5,000). CC BY 4.0.
// Stations are one entity each. Free-floating vehicles are grouped into 250 m cells (feeds/cluster.ts): GBFS vehicle
// ids rotate after every rental, so a vehicle cannot be followed, and 8,000 single marks would only crowd the map.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';
import { clusterPoints } from '../feeds/cluster.ts';

/** Mirrors `BikeData` in server/src/connectors/nextbike.ts. */
interface BikeData {
  /** [lon, lat, bikesAvailable, docksAvailable, capacity, name] */
  stations: [number, number, number, number, number, string][];
  free: [number, number][];
  totals: { stations: number; bikesAtStations: number; freeBikes: number };
  lastUpdated: number;
}
/** Mirrors `CabData` in server/src/feeds/sharing.ts. */
interface CabData {
  /** [lon, lat, bikesAvailable, docksAvailable, name] */
  stations: [number, number, number, number, string][];
  free: [number, number][];
  totals: { stations: number; bikesAtStations: number; freeBikes: number };
  lastUpdated: number;
}
/** Mirrors `ScooterData` in server/src/feeds/sharing.ts. */
interface ScooterData {
  /** [lon, lat, battery % (-1 unknown), range km (-1 unknown), seconds since last report] */
  scooters: [number, number, number, number, number][];
  total: number;
  lastUpdated: number;
}

/** Free-floating vehicles are grouped on this grid (metres). */
const CELL_M = 250;
const ll = (lon: number, lat: number) => `${lon.toFixed(5)},${lat.toFixed(5)}`;
const statusOf = (bikes: number, docks: number, cap: number) => (bikes === 0 ? 'Empty' : cap > 0 && docks === 0 ? 'Full' : 'Open');

function station(src: string, operator: string, lon: number, lat: number, bikes: number, docks: number, cap: number, name: string, t: number, expires: number): Entity {
  return {
    id: `${src}:${ll(lon, lat)}`, kind: 'bikeshare', source: src, basis: 'observed', label: name || `${operator} station`,
    lat, lon, t, expires,
    props: { bikes, docks, capacity: cap || bikes + docks, status: statusOf(bikes, docks, cap || bikes + docks), operator },
  };
}

/** Free bikes or scooters in one 250 m cell → one entity. */
function clusters<T>(src: string, items: T[], at: (x: T) => [number, number], t: number, expires: number, f: (n: number, items: T[]) => Pick<Entity, 'label'> & { props: Record<string, unknown> }): Entity[] {
  return clusterPoints(items, at, CELL_M).map((c) => ({ id: `${src}:free:${c.key}`, kind: 'bikeshare', source: src, basis: 'observed', lat: c.lat, lon: c.lon, t, expires, ...f(c.items.length, c.items) }));
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const nextbike = defineAdapter<[BikeData]>({
  id: 'bikes',
  urls: ['/api/bikes'],
  intervalMs: 150e3, // the Worker refreshes it every 5 min
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [] } : undefined;
    const d = f.data, t = d.lastUpdated || f.updated || now, exp = now + 20 * 60e3;
    return {
      entities: [
        ...d.stations.map(([lon, lat, b, k, cap, name]) => station('bikes', 'nextbike', lon, lat, b, k, cap, name, t, exp)),
        ...clusters('bikes', d.free, (p) => p, t, exp, (n) => ({ label: plural(n, 'nextbike bike', 'nextbike bikes'), props: { bikes: n, kick: 'Bike share, free-floating', status: 'Parked outside a station (within about 250 m)', operator: 'nextbike' } })),
      ],
    };
  },
  record: {
    name: 'Bike share: nextbike Berlin', provider: 'nextbike GmbH (GBFS 2.x, network "bn"), via the Living Berlin Worker', category: 'streets',
    docs: 'https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json', license: 'CC0 1.0 (credited anyway)', dataType: 'GBFS JSON',
    updateFrequency: 'Worker polls every 5 min', limitations: 'Bikes parked outside a station are grouped into 250 m cells; GBFS bike ids change after every rental.',
  },
});

const callabike = defineAdapter<[CabData]>({
  id: 'callabike',
  urls: ['/api/feeds/callabike'],
  intervalMs: 240e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [] } : undefined;
    const d = f.data, t = d.lastUpdated || f.updated || now, exp = now + 30 * 60e3;
    return {
      entities: [
        ...d.stations.map(([lon, lat, b, k, name]) => station('callabike', 'Call a Bike', lon, lat, b, k, b + k, name, t, exp)),
        ...clusters('callabike', d.free, (p) => p, t, exp, (n) => ({ label: plural(n, 'Call a Bike bike', 'Call a Bike bikes'), props: { bikes: n, kick: 'Bike share, free-floating', status: 'Parked outside a station (within about 250 m)', operator: 'Call a Bike' } })),
      ],
    };
  },
  record: {
    name: 'Bike share: Call a Bike', provider: 'Deutsche Bahn Connect GmbH, via MobiData BW (NVBW), via the Living Berlin Worker', category: 'streets',
    docs: 'https://www.mobidata-bw.de/dataset/bikesh', license: 'dl-de/by-2.0 (Datenlizenz Deutschland – Namensnennung 2.0)', dataType: 'GBFS 2.3 JSON',
    updateFrequency: 'Worker polls every 4 min (feed ttl)', limitations: 'Germany-wide feed filtered to Berlin. Bikes outside a station are grouped into 250 m cells.',
  },
});

const scooters = defineAdapter<[ScooterData]>({
  id: 'scooters',
  urls: ['/api/feeds/dott-scooters'],
  intervalMs: 300e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [] } : undefined;
    const d = f.data, t = d.lastUpdated || f.updated || now, exp = now + 30 * 60e3;
    return {
      entities: clusters('scooters', d.scooters, (s) => [s[0], s[1]], t, exp, (n, items) => {
        const bat = items.map((s) => s[2]).filter((v) => v >= 0), rng = items.map((s) => s[3]).filter((v) => v >= 0);
        const avg = (v: number[]) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
        const a = avg(bat), r = rng.length ? Math.max(...rng) : null;
        return {
          label: plural(n, 'Dott e-scooter', 'Dott e-scooters'),
          props: { bikes: n, unit: 'E-scooters', kick: 'E-scooter sharing', status: a == null ? 'Free-floating (within about 250 m)' : `Average battery ${a}%${r != null ? `, best range ${r} km` : ''}`, operator: 'Dott' },
        };
      }),
    };
  },
  record: {
    name: 'E-scooters: Dott Berlin', provider: 'Dott (GBFS 2.3), via the Living Berlin Worker', category: 'streets',
    docs: 'https://gbfs.api.ridedott.com/public/v2/berlin/gbfs.json', license: 'CC BY 4.0 (per the MobilityDatabase GBFS catalogue)', dataType: 'GBFS 2.3 JSON',
    updateFrequency: 'Worker polls every 5 min (feed ttl)', limitations: 'Scooters are grouped into 250 m cells. Disabled and reserved scooters are left out.',
  },
});

export default [nextbike, callabike, scooters];
