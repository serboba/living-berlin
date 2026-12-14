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

// ---------- Line colours, labels and API shapes for the transit visuals ----------

export const MODE_LABEL: Record<Mode, string> = {
  ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram', bus: 'Bus', ferry: 'Ferry', rail: 'Regional train',
};

/** Official BVG / S-Bahn Berlin line colours, keyed by GTFS route_short_name. */
export const LINE_COLORS: Record<string, string> = {
  U1: '#7DAD4C', U2: '#DA421E', U3: '#16683D', U4: '#F0D722', U5: '#7E5330',
  U6: '#8C6DAB', U7: '#528DBA', U8: '#224F86', U9: '#F3791D',
  S1: '#DE4DA4', S15: '#DE4DA4', S2: '#005F27', S25: '#005F27', S26: '#005F27', S3: '#0A4C99',
  S41: '#A23B1E', S42: '#C26A36', S45: '#C38737', S46: '#C38737', S47: '#C28A53',
  S5: '#EB7405', S7: '#816DA6', S75: '#816DA6', S8: '#4BB74A', S85: '#A9C66B', S9: '#992746',
};
/** BVG tram red (all Berlin tram lines, Metro and others). */
export const TRAM_COLOR = '#BE1414';
/** BVG bus purple. */
export const BUS_COLOR = '#95276E';
export const FERRY_COLOR = '#0A8FB0';
export const RAIL_COLOR = '#E2001A';

/**
 * Display colour of a line. U-/S-Bahn use the official table; Berlin trams are BVG red; regional trains and
 * non-BVG trams keep a real GTFS colour when the feed has one (the index falls back to MODE_COLORS otherwise).
 */
export function lineColor(name: string, mode: Mode, gtfsColor?: string): string {
  if (LINE_COLORS[name] && (mode === 'ubahn' || mode === 'sbahn')) return LINE_COLORS[name];
  const real = gtfsColor && gtfsColor.toLowerCase() !== MODE_COLORS[mode] ? gtfsColor : null;
  if (mode === 'tram') return real ?? TRAM_COLOR;
  if (mode === 'bus') return BUS_COLOR;
  if (mode === 'ferry') return FERRY_COLOR;
  if (mode === 'rail') return real ?? RAIL_COLOR;
  return real ?? MODE_COLORS[mode];
}

/** Lines are grouped by mode + short name (several GTFS route ids share a name, e.g. four "S5" routes). */
export const lineKey = (mode: Mode | string, name: string) => `${mode}:${name}`;

/** GET /api/transit/routes */
export interface RoutesResponse {
  version: string | null;
  routes: { name: string; mode: Mode; color: string; line: string }[];
}

/** One line of the network drawing (GET /api/transit/lines). */
export interface TransitLine {
  line: string; // lineKey
  name: string;
  mode: Mode;
  color: string;
  /** Polylines, flat [lon, lat, lon, lat, ...] in degrees (5 decimals). */
  paths: number[][];
}

/** GET /api/transit/lines?modes=ubahn,sbahn,tram,rail,ferry (default) or ?modes=bus */
export interface LinesResponse {
  version: string | null;
  lines: TransitLine[];
}

/** GET /api/transit/trip/:key */
export interface TripDetail {
  key: string;
  route: string; // short name, e.g. "U2"
  mode: Mode;
  color: string;
  line: string; // lineKey
  headsign: string;
  origin: string;
  realtime: boolean; // GTFS-RT has predictions for this trip
  /** Predicted − scheduled arrival at the next stop (s), null without realtime. */
  delay: number | null;
  /** Index into stops of the next stop (the one the vehicle is heading to or dwelling at). */
  next: number;
  /** Per stop: name, position, scheduled arrival (s epoch; departure for the first stop), predicted (s epoch) or null. */
  stops: { name: string; lon: number; lat: number; t: number; p: number | null }[];
}

// ---------- Consists: how many cars a vehicle has and how long each is (approximate Berlin fleet) ----------

export interface Consist {
  lens: number[]; // car lengths in metres, front to back
  gap: number; // metres between cars
  wid: number;
  hgt: number;
}

const DOUBLE_DECKER = new Set(['100', '200', '300', 'M19', 'M29']);

/** Typical train/bus formation for a line: U-Bahn small profile (U1–U4) 12.5 m cars, large profile 16 m cars,
 *  S-Bahn class 481 (6 × 18.4 m), Flexity trams (Metro lines 40 m), articulated Metro/express buses. */
export function consistFor(mode: Mode, name: string): Consist {
  const n = (k: number, len: number) => Array.from({ length: k }, () => len);
  switch (mode) {
    case 'ubahn':
      if (name === 'U55') return { lens: n(2, 16), gap: 0.9, wid: 2.65, hgt: 3.4 };
      if (name === 'U4') return { lens: n(4, 12.5), gap: 0.8, wid: 2.3, hgt: 3.2 };
      return /^U[1-3]$/.test(name) ? { lens: n(8, 12.5), gap: 0.8, wid: 2.3, hgt: 3.2 } : { lens: n(6, 16), gap: 0.9, wid: 2.65, hgt: 3.4 };
    case 'sbahn': return { lens: n(6, 18.4), gap: 0.9, wid: 3.1, hgt: 3.6 };
    case 'rail': return { lens: n(5, 26.8), gap: 1, wid: 2.9, hgt: 4.6 };
    case 'tram': return /^M/.test(name) ? { lens: n(5, 7.8), gap: 0.35, wid: 2.4, hgt: 3.4 } : { lens: n(4, 7.6), gap: 0.35, wid: 2.4, hgt: 3.4 };
    case 'bus':
      if (DOUBLE_DECKER.has(name)) return { lens: [13.7], gap: 0, wid: 2.55, hgt: 4.1 };
      return /^[MX]/.test(name) ? { lens: [10.6, 7.2], gap: 0.5, wid: 2.55, hgt: 3.1 } : { lens: [12], gap: 0, wid: 2.55, hgt: 3.1 };
    case 'ferry': return { lens: [25], gap: 0, wid: 6, hgt: 2.6 };
  }
}

export const consistLength = (c: Consist) => c.lens.reduce((a, b) => a + b, 0) + c.gap * (c.lens.length - 1);

/** Rail replacement buses (Schienenersatzverkehr): VBB publishes them as bus routes named after the rail line ("U6", "S41"). */
export const isReplacement = (mode: Mode | string, name: string) => mode === 'bus' && /^(U|S)\d/.test(name);
/** Human label for a route's kind, e.g. "U-Bahn", "Bus", "Replacement bus (SEV)". */
export const kindLabel = (mode: Mode, name: string) => (isReplacement(mode, name) ? 'Replacement bus (SEV)' : MODE_LABEL[mode]);
