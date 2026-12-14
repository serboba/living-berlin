// Pure logic for the traffic layer (traffic.ts): Berlin local time, the time-of-day density curve, the class-based
// fallback simulation and the real-data model (DTVw volume × time of day / live speed).
// No DOM / map imports, so it can be unit-tested in node (tests/traffic.test.ts).

/** Wall-clock time in Berlin: fractional hour 0–24 and weekday (0 = Sunday … 6 = Saturday). */
export interface BerlinClock { hour: number; weekday: number }

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function berlinClock(ms: number): BerlinClock {
  let hour = 0, minute = 0, weekday = 1;
  for (const p of fmt.formatToParts(new Date(ms))) {
    if (p.type === 'hour') hour = +p.value % 24;
    else if (p.type === 'minute') minute = +p.value;
    else if (p.type === 'weekday') weekday = WD[p.value] ?? 1;
  }
  const sec = (ms / 1000) % 60;
  return { hour: hour + minute / 60 + (sec >= 0 ? sec : sec + 60) / 3600, weekday };
}

// Relative traffic volume (1 = weekday peak) by hour, piecewise linear. Shaped after typical German urban
// hourly traffic profiles: a sharp morning peak, a broader afternoon peak, near-empty small hours.
const WEEKDAY: [number, number][] = [
  [0, 0.12], [1, 0.06], [2, 0.04], [3, 0.035], [4, 0.05], [5, 0.15], [6, 0.45], [7, 0.86], [7.5, 1], [8.5, 1],
  [9, 0.8], [10, 0.6], [12, 0.62], [14, 0.66], [15, 0.8], [16, 0.94], [17, 1], [18, 0.94], [19, 0.74],
  [20, 0.5], [21, 0.38], [22, 0.3], [23, 0.2], [24, 0.12],
];
// Saturday: late start, flat daytime plateau, busier late evening and small hours (nights out). Sunday: 80 % of it,
// tapering in the evening to the weekday level (Monday is a work day).
const WEEKEND: [number, number][] = [
  [0, 0.22], [1, 0.15], [2, 0.1], [3, 0.07], [4, 0.05], [5, 0.05], [6, 0.08], [7, 0.12], [8, 0.2], [9, 0.32],
  [10, 0.45], [12, 0.55], [14, 0.56], [16, 0.55], [18, 0.5], [20, 0.4], [22, 0.32], [24, 0.24],
];

function curve(pts: [number, number][], h: number): number {
  for (let i = 1; i < pts.length; i++) {
    const [h1, v1] = pts[i];
    if (h <= h1) {
      const [h0, v0] = pts[i - 1];
      return v0 + ((v1 - v0) * (h - h0)) / (h1 - h0);
    }
  }
  return pts[pts.length - 1][1];
}

export type DensityLevel = 'quiet night' | 'quiet' | 'light' | 'moderate' | 'busy' | 'rush hour';

export interface Density {
  /** 0–1, 1 = weekday rush-hour peak. */
  value: number;
  level: DensityLevel;
  /** Short phrase for the HUD, e.g. "busy (rush hour)". */
  phrase: string;
  weekend: boolean;
}

export function densityAt(ms: number): Density {
  const { hour, weekday } = berlinClock(ms);
  const weekend = weekday === 0 || weekday === 6;
  let value = weekend ? curve(WEEKEND, hour) * (weekday === 0 ? 0.8 : 1) : curve(WEEKDAY, hour);
  if (weekday === 0 && hour >= 18) value = Math.min(value, curve(WEEKDAY, hour));
  const night = hour < 5.5 || hour >= 22;
  const level: DensityLevel = !weekend && value >= 0.85 ? 'rush hour'
    : value >= 0.6 ? 'busy'
    : value >= 0.38 ? 'moderate'
    : value >= 0.17 ? 'light'
    : night ? 'quiet night' : 'quiet';
  const phrase = level === 'rush hour' ? 'busy (rush hour)' : level;
  return { value, level, phrase, weekend };
}

/** Road classes we simulate (OpenMapTiles `transportation.class`). */
export type RoadClass = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary';

export interface ClassProfile {
  /** Cars per km per direction at density 1 (before the on-screen cap). */
  perKm: number;
  /** Free-flow speed, km/h. */
  kmh: number;
  /** Lanes per direction we spread cars over. */
  lanes: number;
  /** How much of the night-time drop this class keeps (motorways stay busier at night, relatively). */
  nightFloor: number;
}

export const PROFILES: Record<RoadClass, ClassProfile> = {
  motorway: { perKm: 40, kmh: 80, lanes: 3, nightFloor: 0.1 },
  trunk: { perKm: 32, kmh: 60, lanes: 2, nightFloor: 0.07 },
  primary: { perKm: 30, kmh: 48, lanes: 2, nightFloor: 0.04 },
  secondary: { perKm: 16, kmh: 42, lanes: 1, nightFloor: 0.025 },
  tertiary: { perKm: 6, kmh: 32, lanes: 1, nightFloor: 0.012 },
};

/** Expected cars per km per direction on a road class at a given density value. */
export function carsPerKm(cls: RoadClass, density: number): number {
  const p = PROFILES[cls];
  return p.perKm * Math.max(density, p.nightFloor);
}

/** Speed in m/s: free flow at night, slower in heavy traffic (city roads more than motorways). */
export function speedMs(cls: RoadClass, density: number): number {
  const p = PROFILES[cls];
  const jam = cls === 'motorway' || cls === 'trunk' ? 0.3 : 0.45;
  return (p.kmh / 3.6) * (1 - jam * density * density);
}

// ---------- real-data model: volume (DTVw) × time of day, speed (live), density = flow / speed ----------

/** Integral of the weekday curve over 24 h, in "peak hours": a weekday's traffic = DAY_PEAK_HOURS × the peak hour. */
export const DAY_PEAK_HOURS = (() => {
  let s = 0;
  for (let m = 0; m < 24 * 60; m++) s += curve(WEEKDAY, (m + 0.5) / 60) / 60;
  return s;
})();

/**
 * Vehicles per hour in ONE direction on a road with the given DTVw (average Mon–Thu vehicles per 24 h, both
 * directions) at a time-of-day density value (densityAt().value, 1 = weekday peak hour).
 */
export function flowPerHour(dtv: number, density: number): number {
  return (dtv * density) / DAY_PEAK_HOURS / 2;
}

/** Jam density per lane (vehicles per km) — the upper bound of the density model. */
export const JAM_PER_LANE_KM = 120;

/**
 * Cars per km in one direction from traffic-flow theory: density k = q / v (flow / speed), capped at jam density.
 * The speed floor keeps a closed or crawling road from going to infinity.
 */
export function flowCarsPerKm(dtv: number, density: number, kmh: number, lanes: number): number {
  return Math.min(lanes * JAM_PER_LANE_KM, flowPerHour(dtv, density) / Math.max(kmh, 6));
}
