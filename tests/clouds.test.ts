import { describe, expect, it } from 'vitest';
import { gridPoints, normalizeBrightSky, normalizeOpenMeteo, openMeteoUrl } from '../server/src/connectors/openmeteo-clouds.ts';
import { conditionToWmo, wmoPrecip } from '../shared/clouds.ts';
import { weatherGradeFrom } from '../web/src/layers/atmosphere/grade.ts';

// Shape of an Open-Meteo multi-location response (an array, one object per requested point; documented format).
const om = (lon: number, lat: number, c: Record<string, number | null>) => ({
  latitude: lat + 0.01, longitude: lon - 0.01, generationtime_ms: 0.3, utc_offset_seconds: 0, timezone: 'GMT',
  timezone_abbreviation: 'GMT', elevation: 40,
  current_units: { time: 'iso8601', interval: 'seconds', cloud_cover: '%' },
  current: { time: '2026-12-13T17:00', interval: 900, ...c },
});

describe('openmeteo-clouds', () => {
  it('builds a 5×5 grid over the Berlin bbox and one multi-point URL', () => {
    const pts = gridPoints();
    expect(pts).toHaveLength(25);
    expect(pts[0]).toEqual([13.08, 52.34]);
    expect(pts[24]).toEqual([13.76, 52.68]);
    const u = new URL(openMeteoUrl(pts));
    expect(u.searchParams.get('latitude')!.split(',')).toHaveLength(25);
    expect(u.searchParams.get('current')).toContain('cloud_cover_low');
  });

  it('normalises a multi-location response', () => {
    const pts: [number, number][] = [[13.08, 52.34], [13.76, 52.68]];
    const j = [
      om(13.08, 52.34, { cloud_cover: 100, cloud_cover_low: 90, cloud_cover_mid: 40, cloud_cover_high: 0, precipitation: 0.3, rain: 0.3, snowfall: 0, weather_code: 61, visibility: 8000, wind_speed_10m: 12, wind_direction_10m: 350 }),
      om(13.76, 52.68, { cloud_cover: 80, cloud_cover_low: 60, cloud_cover_mid: null, cloud_cover_high: 10, precipitation: 0, rain: 0, snowfall: 0, weather_code: 3, visibility: null, wind_speed_10m: 12, wind_direction_10m: 10 }),
    ];
    const n = normalizeOpenMeteo(j, pts);
    expect(n.t).toBe('2026-12-13T17:00:00.000Z');
    expect(n.source).toBe('open-meteo');
    expect(n.grid[0]).toEqual({ lon: 13.08, lat: 52.34, low: 90, mid: 40, high: 0, total: 100, precip: 0.3, snow: 0, code: 61, visibility: 8000 });
    expect(n.grid[1]).toMatchObject({ mid: null, visibility: null, code: 3 });
    expect(n.wind.speed).toBe(12);
    expect(n.wind.dir).toBe(0); // circular mean of 350° and 10°
  });

  it('accepts a single-location object and rejects junk', () => {
    expect(normalizeOpenMeteo(om(13.4, 52.5, { cloud_cover: 5 })).grid).toHaveLength(1);
    expect(() => normalizeOpenMeteo({ error: true, reason: 'Daily API request limit exceeded.' })).toThrow();
    expect(() => normalizeOpenMeteo([])).toThrow();
  });

  it('falls back to station observations, deduplicated by station', () => {
    const r = (id: number, name: string, lon: number, lat: number, w: Record<string, unknown>) => ({
      weather: { source_id: id, timestamp: '2026-12-13T17:00:00+00:00', ...w }, sources: [{ id, station_name: name, lon, lat }],
    });
    const n = normalizeBrightSky([
      r(1, 'Berlin-Tempelhof', 13.4, 52.47, { cloud_cover: 100, condition: 'rain', precipitation_60: 0.2, wind_speed_10: 11.9, wind_direction_10: 70, visibility: 5284 }),
      r(1, 'Berlin-Tempelhof', 13.4, 52.47, { cloud_cover: 100, condition: 'rain' }),
      r(2, 'Potsdam', 13.06, 52.38, { cloud_cover: 75, condition: 'dry', wind_speed_10: 13.7, wind_direction_10: 80 }),
      { nonsense: true },
    ]);
    expect(n.source).toBe('brightsky');
    expect(n.grid).toHaveLength(2);
    expect(n.grid[0]).toEqual({ lon: 13.4, lat: 52.47, low: null, mid: null, high: null, total: 100, precip: 0.2, snow: null, code: 61, visibility: 5284 });
    expect(n.grid[1].code).toBe(2);
    expect(() => normalizeBrightSky([])).toThrow();
  });

  it('classifies conditions', () => {
    expect(conditionToWmo('thunderstorm', 100, 3)).toBe(95);
    expect(conditionToWmo('dry', 5, 0)).toBe(0);
    expect(conditionToWmo(null, 50, 0)).toBeNull();
    expect(wmoPrecip(73)).toBe('snow');
    expect(wmoPrecip(66)).toBe('sleet');
    expect(wmoPrecip(3)).toBe('none');
  });
});

describe('weatherGradeFrom', () => {
  it('is neutral when clear and dry', () => {
    expect(weatherGradeFrom({ cover: 0, code: 0, condition: 'dry', precipRate: 0, visibility: 30000 })).toEqual({ overcast: 0, fog: 0, precipitation: 'none', storm: false, wetness: 0 });
  });
  it('grades overcast rain and storms', () => {
    const g = weatherGradeFrom({ cover: 100, code: 63, condition: 'rain', precipRate: 1.5, visibility: 5000 });
    expect(g.overcast).toBeGreaterThan(0.8);
    expect(g.precipitation).toBe('rain');
    expect(g.wetness).toBeGreaterThan(0.5);
    expect(weatherGradeFrom({ cover: 100, code: 95, condition: null, precipRate: 4, visibility: null }).storm).toBe(true);
    expect(weatherGradeFrom({ cover: 100, code: 45, condition: 'fog', precipRate: 0, visibility: 300 }).fog).toBeGreaterThan(0.7);
  });
  it('prefers the observed condition over the model code', () => {
    expect(weatherGradeFrom({ cover: 100, code: 3, condition: 'snow', precipRate: 0.4, visibility: null }).precipitation).toBe('snow');
  });
});
