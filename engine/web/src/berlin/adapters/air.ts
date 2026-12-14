// Air quality: Berlin's BLUME monitoring stations (gaps filled from the Umweltbundesamt) → the engine's `sensor` kind
// (layer "Weather & environment sensors"; the card lists `props.readings`), plus an `air-quality` event for a
// station whose European Air Quality Index band is Poor or worse. Server side: server/src/feeds/air.ts (hourly values).
import type { CityEvent, Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

type Pollutant = 'pm25' | 'pm10' | 'no2' | 'o3';
/** Mirrors `AirStation` / `AirData` in server/src/feeds/air.ts. */
interface AirStation {
  code: string; euCode: string | null; name: string; type: string; address: string | null; lon: number; lat: number; t: string | null;
  pm25: number | null; pm10: number | null; no2: number | null; o3: number | null; lqi: number | null; aqi: number | null; dominant: Pollutant | null;
  src: Partial<Record<Pollutant, 'BLUME' | 'UBA'>>;
}
interface AirData { t: string | null; stations: AirStation[]; city: { aqi: number | null; label: string | null; worst: string | null; reporting: number } }

const EAQI = ['Good', 'Fair', 'Moderate', 'Poor', 'Very poor', 'Extremely poor'];
const LQI = ['very good', 'good', 'satisfactory', 'sufficient', 'poor', 'very poor'];
const NAME: Record<Pollutant, string> = { pm25: 'PM2.5', pm10: 'PM10', no2: 'Nitrogen dioxide (NO₂)', o3: 'Ozone (O₃)' };
const TYPE: Record<string, string> = { background: 'Urban background', traffic: 'Roadside', suburb: 'Outskirts' };

export default defineAdapter<[AirData]>({
  id: 'air',
  urls: ['/api/feeds/air-quality'],
  intervalMs: 10 * 60e3, // hourly values; the Worker polls every 20 min
  staleAfterMs: 3 * 3600e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [], events: [] } : undefined;
    const exp = now + 3 * 3600e3, entities: Entity[] = [], events: CityEvent[] = [];
    for (const s of f.data.stations) {
      if (!s.t) continue;
      const t = Date.parse(s.t), readings: { name: string; value: string; unit?: string }[] = [];
      if (s.aqi != null) readings.push({ name: 'Air quality (EAQI)', value: `${EAQI[s.aqi - 1] ?? s.aqi}${s.dominant ? `, set by ${NAME[s.dominant]}` : ''}` });
      if (s.lqi != null) readings.push({ name: 'Berlin LQI', value: `${s.lqi} (${LQI[Math.round(s.lqi) - 1] ?? ''})` });
      for (const p of ['pm25', 'pm10', 'no2', 'o3'] as Pollutant[]) if (s[p] != null) readings.push({ name: NAME[p], value: String(s[p]), unit: `µg/m³, 1-h mean${s.src[p] === 'UBA' ? ' (UBA)' : ''}` });
      entities.push({
        id: 'air:' + s.code, kind: 'sensor', source: 'air', basis: 'observed', label: `Air quality: ${s.name}`, lat: s.lat, lon: s.lon, t, expires: exp,
        props: { readings, station: TYPE[s.type] ?? s.type, ...(s.address ? { address: s.address } : {}) },
      });
      if (s.aqi != null && s.aqi >= 4 && now - t < 3 * 3600e3) events.push({
        id: `air:${s.code}:${s.t}`, kind: 'air-quality', source: 'air', basis: 'observed', title: `${EAQI[s.aqi - 1]} air at ${s.name}`,
        detail: s.dominant ? `${NAME[s.dominant]} ${s[s.dominant]} µg/m³ (1-h mean).` : undefined, lat: s.lat, lon: s.lon, place: s.name,
        t, severity: s.aqi >= 5 ? 2 : 1, expires: t + 3 * 3600e3, props: { station: s.code },
      });
    }
    return { entities, events };
  },
  record: {
    name: 'Air quality (BLUME, UBA)', provider: 'Berliner Luftgüte-Messnetz (BLUME), SenMVKU Berlin; Umweltbundesamt, via the Living Berlin Worker', category: 'environment',
    docs: 'https://luftdaten.berlin.de/api', license: 'dl-de/by-2.0 (Datenlizenz Deutschland – Namensnennung 2.0)', dataType: 'JSON (hourly means)',
    updateFrequency: 'hourly values; the Worker polls every 20 min', limitations: 'EAQI bands computed from hourly values (the EEA uses 24-h means for particles).',
  },
});
