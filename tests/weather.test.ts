import { describe, expect, it } from 'vitest';
import { normalizeWeather } from '../server/src/connectors/brightsky-weather.ts';

// Trimmed from a live https://api.brightsky.dev/current_weather?lat=52.52&lon=13.405 response (2026-12-13).
const sample = {
  weather: {
    source_id: 303711, timestamp: '2026-12-13T17:00:00+00:00', cloud_cover: 100, condition: 'rain',
    precipitation_10: 0.0, precipitation_30: 0.0, precipitation_60: 0.2, wind_direction_10: 70, wind_direction_60: 75,
    wind_speed_10: 11.9, wind_speed_60: 10.1, temperature: 0.6, icon: 'cloudy',
  },
  sources: [
    { id: 303711, station_name: 'Berlin-Tempelhof' },
    { id: 254907, station_name: 'Potsdam' },
  ],
};

describe('normalizeWeather', () => {
  it('maps Bright Sky fields to WeatherNow', () => {
    expect(normalizeWeather(sample)).toEqual({
      t: '2026-12-13T17:00:00.000Z', temperature: 0.6, condition: 'rain', icon: 'cloudy', cloudCover: 100,
      windSpeed: 11.9, windDirection: 70, precipitation: 0.2, station: 'Berlin-Tempelhof',
    });
  });
  it('uses nulls and fallbacks for missing values', () => {
    const w = normalizeWeather({ weather: { timestamp: '2026-12-13T17:00:00Z', wind_speed_30: 5, precipitation_10: 0.1, temperature: null }, sources: [] });
    expect(w).toMatchObject({ temperature: null, condition: null, icon: null, cloudCover: null, windSpeed: 5, windDirection: null, precipitation: 0.1, station: null });
  });
  it('rejects a response without an observation', () => {
    expect(() => normalizeWeather({})).toThrow();
  });
});
