// Current weather in Berlin: DWD observations (SYNOP station Berlin-Tempelhof, with fallbacks) via Bright Sky.
// https://brightsky.dev/docs/#/operations/getCurrentWeather
import { getJson, type Connector } from '../core/connector.ts';

/** Mirrors `WeatherNow` in web/src/core/types.ts (the server can't import web/). Keep the two in sync. */
export interface WeatherNow {
  t: string; // ISO time of the observation
  temperature: number | null; // °C
  condition: string | null; // dry, fog, rain, sleet, snow, hail, thunderstorm
  icon: string | null; // clear-day, partly-cloudy-night, rain, ...
  cloudCover: number | null; // %
  windSpeed: number | null; // km/h
  windDirection: number | null; // degrees
  precipitation: number | null; // mm in the last 60 min (or 30/10 min if that is all the station gives)
  station: string | null;
}

const URL_NOW = 'https://api.brightsky.dev/current_weather?lat=52.52&lon=13.405';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const first = (...vs: unknown[]): number | null => { for (const v of vs) { const n = num(v); if (n !== null) return n; } return null; };

/** Normalise a Bright Sky /current_weather response. Throws if it has no observation. */
export function normalizeWeather(j: any): WeatherNow {
  const w = j?.weather;
  if (!w || typeof w.timestamp !== 'string') throw new Error('no current weather in response');
  const src = Array.isArray(j.sources) ? j.sources.find((s: any) => s?.id === w.source_id) ?? j.sources[0] : null;
  return {
    t: new Date(w.timestamp).toISOString(),
    temperature: num(w.temperature),
    condition: str(w.condition),
    icon: str(w.icon),
    cloudCover: num(w.cloud_cover),
    windSpeed: first(w.wind_speed_10, w.wind_speed_30, w.wind_speed_60),
    windDirection: first(w.wind_direction_10, w.wind_direction_30, w.wind_direction_60),
    precipitation: first(w.precipitation_60, w.precipitation_30, w.precipitation_10),
    station: str(src?.station_name),
  };
}

export const brightskyWeather: Connector<WeatherNow> = {
  id: 'brightsky-weather',
  intervalMs: 10 * 60_000,
  attribution: 'Weather: © Deutscher Wetterdienst (DWD), via Bright Sky',
  async fetch() {
    return normalizeWeather(await getJson(URL_NOW));
  },
};
