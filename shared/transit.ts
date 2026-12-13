// The compact transit index produced by tools/build-gtfs.ts and read by the server.

export interface TransitIndex {
  version: 1;
  generated: string; // ISO time of the build
  source: string; // GTFS URL
  feedStart: string; // YYYYMMDD, day 0 of every service bitset
  days: number; // number of days covered by the bitsets
  routes: { id: string; name: string; type: number; mode: Mode; color: string }[];
  stops: { name: string; lon: number; lat: number }[];
  /** Polylines: flat [lon, lat, lon, lat, ...] (1e-5 deg ints) and cumulative metres per point. */
  shapes: { c: number[]; d: number[] }[];
  /** Stop pattern: route, shape (-1 = straight lines between stops), headsign, stops, distance of each stop along the shape. */
  patterns: { r: number; s: number; h: string; st: number[]; d: number[] }[];
  /** Time profiles: [arr0, dep0, arr1, dep1, ...] seconds relative to the trip's first departure. */
  profiles: number[][];
  /** Base64 bitsets: bit i set = service runs on feedStart + i days. */
  services: string[];
  /** Columnar trips. */
  trips: { id: string[]; p: number[]; f: number[]; v: number[]; t0: number[] };
}

export type Mode = 'ubahn' | 'sbahn' | 'tram' | 'bus' | 'ferry' | 'rail';

export function modeOf(routeType: number): Mode {
  if (routeType === 109) return 'sbahn';
  if (routeType === 400 || routeType === 1) return 'ubahn';
  if (routeType === 900 || routeType === 0) return 'tram';
  if (routeType === 700 || routeType === 3 || (routeType >= 700 && routeType < 800)) return 'bus';
  if (routeType === 1000 || routeType === 4) return 'ferry';
  return 'rail';
}

export const MODE_COLORS: Record<Mode, string> = {
  ubahn: '#1f5fbf', // blue
  sbahn: '#2f9e44', // green
  tram: '#d6336c', // red
  bus: '#8e44ad', // purple
  ferry: '#0ca5a5', // teal
  rail: '#e8590c', // regional trains, orange
};

/** Vehicle row sent to the browser: [routeIdx, lon0, lat0, lon1, lat1, bearing, delaySec, tripKey] */
export type VehicleRow = [number, number, number, number, number, number, number | null, string];
