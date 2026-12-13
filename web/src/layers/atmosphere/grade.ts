// Pure weather → "scene grade" mapping. The map style (applyTimeOfDay) uses the grade to grey/desaturate the city,
// thicken fog and wet the streets; the atmosphere layer uses it to pick its particle effects.
import { wmoLabel, wmoPrecip } from '../../../../shared/clouds.ts';

export type Precipitation = 'none' | 'rain' | 'snow' | 'sleet';

export interface WeatherGrade {
  /** 0 = clear blue sky … 1 = heavy grey overcast. */
  overcast: number;
  /** 0 = clear air … 1 = thick fog (visibility ≲ 200 m). */
  fog: number;
  precipitation: Precipitation;
  storm: boolean;
  /** 0 = dry streets … 1 = soaked (puddles, reflections). */
  wetness: number;
}

export const NEUTRAL_GRADE: WeatherGrade = { overcast: 0, fog: 0, precipitation: 'none', storm: false, wetness: 0 };

export interface GradeInput {
  /** Total cloud cover in % at the view (null = unknown). */
  cover: number | null;
  /** WMO code from the model (Open-Meteo) or derived from observations. */
  code: number | null;
  /** Observed DWD condition from Bright Sky (dry, fog, rain, sleet, snow, hail, thunderstorm), preferred over `code`. */
  condition: string | null;
  /** Precipitation rate in mm/h at the view (radar or station). */
  precipRate: number;
  /** Visibility in metres. */
  visibility: number | null;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

export function precipKind(condition: string | null, code: number | null): Precipitation {
  switch (condition) {
    case 'rain': case 'thunderstorm': return 'rain';
    case 'snow': return 'snow';
    case 'sleet': case 'hail': return 'sleet';
    case 'dry': case 'fog': return 'none';
  }
  const k = wmoPrecip(code);
  return k === 'hail' ? 'sleet' : k;
}

export function weatherGradeFrom(i: GradeInput): WeatherGrade {
  const precipitation = precipKind(i.condition, i.code);
  const storm = i.condition === 'thunderstorm' || (i.code !== null && i.code >= 95);
  const rate = Math.max(0, i.precipRate);
  let overcast = i.cover === null ? 0 : smooth((i.cover - 25) / 70) * 0.9;
  if (i.cover !== null && i.cover >= 95) overcast = Math.max(overcast, 0.85);
  if (precipitation !== 'none') overcast = Math.max(overcast, 0.75 + 0.2 * clamp01(rate / 4));
  if (storm) overcast = 1;
  // Fog from visibility on a log scale: 5 km → 0, 200 m → 1.
  let fog = 0;
  if (i.visibility !== null && i.visibility < 5000) fog = clamp01(Math.log(5000 / Math.max(50, i.visibility)) / Math.log(25));
  if (i.condition === 'fog' || i.code === 45 || i.code === 48) fog = Math.max(fog, 0.6);
  let wetness = 0;
  if (precipitation === 'rain') wetness = 0.45 + 0.55 * clamp01(rate / 2);
  else if (precipitation === 'sleet') wetness = 0.6;
  else if (precipitation === 'snow') wetness = 0.25;
  else if (rate > 0) wetness = 0.3 * clamp01(rate / 0.5); // it rained in the last hour
  const r = (x: number) => Math.round(x * 100) / 100;
  return { overcast: r(overcast), fog: r(fog), precipitation, storm, wetness: r(wetness) };
}

/** Human summary like "Overcast, light rain" or "Clear sky". */
export function describeWeather(cover: number | null, kind: Precipitation, rate: number, storm: boolean, fog: number, code: number | null): string {
  const sky = cover === null ? (wmoLabel(code) ?? 'Sky unknown')
    : cover < 12 ? 'Clear sky' : cover < 40 ? 'Mostly clear' : cover < 70 ? 'Partly cloudy' : cover < 92 ? 'Mostly cloudy' : 'Overcast';
  const parts = [sky];
  if (fog >= 0.5) parts.push('fog');
  else if (fog >= 0.2) parts.push('mist');
  if (storm) parts.push('thunderstorm');
  if (kind !== 'none') {
    const adj = rate < 0.5 ? 'light ' : rate >= 4 ? 'heavy ' : '';
    parts.push(adj + kind);
  }
  return parts.join(', ');
}
