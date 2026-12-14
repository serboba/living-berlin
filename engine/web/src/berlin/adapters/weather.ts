// The sky over Berlin: the env reading `weather` that the engine's sky, clouds, rain, snow and wet streets follow
// (web/src/main.ts sky(): cloud, visibilityM, precipMmH, rainMmH, snowMmH, snowDepthM, tempC, windMps, wx, text).
//
// Two of our Worker's connectors feed it:
//   /api/weather  brightsky-weather: DWD station observation (Berlin-Tempelhof) via Bright Sky: temperature, wind,
//                 condition, last hour's precipitation, total cloud. Observed.
//   /api/clouds   openmeteo-clouds: DWD ICON model on a 5×5 grid via Open-Meteo (falls back to Bright Sky stations
//                 server-side): cloud layers, precipitation, snowfall, weather code, wind.
// Bright Sky first for what a station measures; the model for cloud layers and for everything when Bright Sky is down
// (it often answers 5xx). Either one alone is enough; neither means the previous reading stays.
import { defineAdapter, compact, fresh, num, round, type Envelope } from '../adapter.ts';

/** Mirrors `WeatherNow` in server/src/connectors/brightsky-weather.ts. */
interface WeatherNow {
  t: string; temperature: number | null; condition: string | null; icon: string | null; cloudCover: number | null;
  windSpeed: number | null; windDirection: number | null; precipitation: number | null; station: string | null;
}
/** Mirrors `CloudsNow` / `CloudCell` in shared/clouds.ts (percentages, mm, cm, metres, km/h). */
interface CloudCell { lon: number; lat: number; low: number | null; mid: number | null; high: number | null; total: number | null; precip: number | null; snow: number | null; code: number | null; visibility: number | null }
interface CloudsNow { t: string; source: 'open-meteo' | 'brightsky'; grid: CloudCell[]; wind: { speed: number | null; dir: number | null } }

type Wx = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'sleet' | 'thunder';
const WORDS: Record<Wx, string> = { clear: 'Clear', cloudy: 'Cloudy', fog: 'Fog', rain: 'Rain', snow: 'Snow', sleet: 'Sleet', thunder: 'Thunderstorm' };

/** WMO weather code → what the scene draws (as Living Boston's weather-now adapter). */
export function fromWmo(code: number, cloud: number): Wx {
  if (code >= 95) return 'thunder';
  if ([56, 57, 66, 67].includes(code)) return 'sleet';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) return 'rain';
  if (code === 45 || code === 48) return 'fog';
  return code >= 3 || cloud >= 0.6 ? 'cloudy' : 'clear';
}
/** Bright Sky condition (dry, fog, rain, sleet, snow, hail, thunderstorm) → what the scene draws. */
function fromCondition(c: string | null, cloud: number): Wx | undefined {
  switch (c) {
    case 'fog': return 'fog';
    case 'rain': return 'rain';
    case 'sleet': case 'hail': return 'sleet';
    case 'snow': return 'snow';
    case 'thunderstorm': return 'thunder';
    case 'dry': return cloud >= 0.6 ? 'cloudy' : 'clear';
    default: return undefined;
  }
}

const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined; };
/** The grid cell nearest Mitte. */
const central = (g: CloudCell[]) => g.reduce((b, c) => (Math.hypot(c.lon - 13.405, c.lat - 52.52) < Math.hypot(b.lon - 13.405, b.lat - 52.52) ? c : b));
/** Open-Meteo's `current` amounts cover the preceding 15 minutes; the scene wants a rate per hour. */
const PER_HOUR = 4;
/** Observations older than this are not "now". */
const MAX_AGE = 2 * 3600e3;

export default defineAdapter<[WeatherNow, CloudsNow]>({
  id: 'weather',
  urls: ['/api/weather', '/api/clouds'],
  intervalMs: 5 * 60e3,
  staleAfterMs: 2 * 3600e3,
  map([bsE, omE]: [Envelope<WeatherNow> | null, Envelope<CloudsNow> | null], { now }) {
    const bs = fresh(bsE) && now - Date.parse(bsE.data.t) < MAX_AGE ? bsE.data : null;
    const om = omE?.data && omE.data.grid.length && now - Date.parse(omE.data.t) < 3 * MAX_AGE ? omE.data : null;
    if (!bs && !om) return undefined; // keep the last reading; health says why
    const c = om ? central(om.grid) : null;
    const cloudPct = mean(om?.grid.map((g) => g.total) ?? []) ?? num(bs?.cloudCover);
    const cloud = cloudPct === undefined ? undefined : cloudPct / 100;
    const wx: Wx = fromCondition(bs?.condition ?? null, cloud ?? 0) ?? (c?.code != null ? fromWmo(c.code, cloud ?? 0) : (cloud ?? 0) >= 0.6 ? 'cloudy' : 'clear');
    const omRate = (v: number | null | undefined) => (v == null ? undefined : v * PER_HOUR);
    const precip = num(bs?.precipitation) ?? omRate(c?.precip); // Bright Sky: mm in the last hour = mm/h
    const snowing = wx === 'snow';
    // Open-Meteo snowfall is cm of fresh snow per 15 min; like Living Boston's adapter, snowMmH is mm of snow per hour
    const snowMmH = !snowing ? 0 : c?.snow != null && c.snow > 0 ? c.snow * 10 * PER_HOUR : precip;
    const layer = (k: 'low' | 'mid' | 'high') => { const m = om ? mean(om.grid.map((g) => g[k])) : undefined; return m === undefined ? undefined : round(m / 100, 2); };
    const windKmh = num(bs?.windSpeed) ?? num(om?.wind.speed);
    const value = compact({
      tempC: round(num(bs?.temperature)),
      windMps: windKmh === undefined ? undefined : round(windKmh / 3.6),
      windDir: num(bs?.windDirection) ?? num(om?.wind.dir),
      cloud: round(cloud, 2),
      cloudLow: layer('low'), cloudMid: layer('mid'), cloudHigh: layer('high'),
      visibilityM: num(c?.visibility),
      precipMmH: round(precip, 2),
      rainMmH: snowing ? 0 : round(precip, 2),
      snowMmH: round(snowMmH, 2),
      wx, text: WORDS[wx],
      sources: [bs ? `DWD station ${bs.station ?? ''} via Bright Sky`.replace('  ', ' ') : null, om ? (om.source === 'open-meteo' ? 'DWD ICON via Open-Meteo (model)' : 'DWD stations via Bright Sky') : null].filter(Boolean),
    });
    const t = Math.max(bs ? Date.parse(bs.t) : 0, om ? Date.parse(om.t) : 0);
    return { env: [{ key: 'weather', value, t, basis: bs ? 'observed' : 'estimated' }] };
  },
  record: {
    name: 'Weather and sky', provider: 'Deutscher Wetterdienst (DWD) via Bright Sky; DWD ICON via Open-Meteo', category: 'weather',
    docs: 'https://brightsky.dev/docs/', license: 'DWD: CC BY 4.0 (GeoNutzV); Open-Meteo: CC BY 4.0', dataType: 'JSON',
    limitations: 'Station observation when Bright Sky answers; otherwise the ICON model. Visibility only when a source reports it.',
  },
});
