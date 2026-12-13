// Clouds / sky state shared by the server connector (openmeteo-clouds) and the web atmosphere layer.
import { BERLIN } from './geo.ts';

/** [west, south, east, north] */
export const BERLIN_BBOX: [number, number, number, number] = [BERLIN.bounds.west, BERLIN.bounds.south, BERLIN.bounds.east, BERLIN.bounds.north];
export const CLOUD_GRID_N = 5;

export interface CloudCell {
  lon: number;
  lat: number;
  /** Cloud cover in % by level (null when the source has no level split). */
  low: number | null;
  mid: number | null;
  high: number | null;
  total: number | null;
  /** Precipitation in mm (preceding 15 min for Open-Meteo `current`, 60 min for station observations). */
  precip: number | null;
  /** Snowfall in cm (Open-Meteo). */
  snow: number | null;
  /** WMO weather interpretation code (0 clear … 95–99 thunderstorm). */
  code: number | null;
  /** Visibility in metres. */
  visibility: number | null;
}

export interface CloudsNow {
  t: string; // ISO time the values are valid for
  source: 'open-meteo' | 'brightsky';
  grid: CloudCell[];
  /** Mean wind at 10 m over the grid: km/h, and the direction it blows FROM in degrees. */
  wind: { speed: number | null; dir: number | null };
}

/** Map a Bright Sky / DWD `condition` (+ cloud cover) to a WMO code, so both sources speak one language. */
export function conditionToWmo(condition: string | null, cloud: number | null, precip: number | null): number | null {
  const heavy = (precip ?? 0) >= 2.5, moderate = (precip ?? 0) >= 0.5;
  switch (condition) {
    case 'thunderstorm': return 95;
    case 'hail': return 96;
    case 'fog': return 45;
    case 'snow': return heavy ? 75 : moderate ? 73 : 71;
    case 'sleet': return heavy ? 67 : 66;
    case 'rain': return heavy ? 65 : moderate ? 63 : 61;
    case 'dry':
      if (cloud === null) return null;
      return cloud >= 88 ? 3 : cloud >= 50 ? 2 : cloud >= 12 ? 1 : 0;
    default: return null;
  }
}

export type PrecipKind = 'none' | 'rain' | 'snow' | 'sleet' | 'hail';

/** What kind of precipitation a WMO code means. */
export function wmoPrecip(code: number | null): PrecipKind {
  if (code === null) return 'none';
  if ((code >= 51 && code <= 55) || (code >= 61 && code <= 65) || (code >= 80 && code <= 82) || code === 95) return 'rain';
  if (code === 56 || code === 57 || code === 66 || code === 67) return 'sleet';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code === 96 || code === 99) return 'hail';
  return 'none';
}

export function wmoLabel(code: number | null): string | null {
  if (code === null) return null;
  const L: Record<number, string> = {
    0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Heavy freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Rain showers', 81: 'Rain showers',
    82: 'Violent rain showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm',
    96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail',
  };
  return L[code] ?? null;
}
