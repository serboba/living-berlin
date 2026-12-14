// Power grid: Germany's live generation mix, renewable share and day-ahead price (Energy-Charts, Fraunhofer ISE; price
// Bundesnetzagentur | SMARD.de; both CC BY 4.0), from the Worker's `energy-charts` connector (server/src/feeds/power.ts).
// National data with no place on the map: no entities, only the env reading `power`, which berlin/extras/power-panel.ts
// shows as a small panel (mix bars with GW and shares, renewable share over the last hours, price).
import { defineAdapter } from '../adapter.ts';

export type SourceKind = 'wind' | 'solar' | 'hydro' | 'biomass' | 'lignite' | 'coal' | 'gas' | 'oil' | 'other';
/** Mirrors `PowerData` in server/src/feeds/power.ts. */
export interface PowerData {
  t: string;
  mix: { kind: SourceKind; label: string; mw: number }[];
  generationMw: number; loadMw: number | null;
  renewableShareLoad: number | null; renewableShareGen: number | null;
  windMw: number; solarMw: number;
  history: [number, number][];
  price: { eurMwh: number; t: string; validUntil: string | null } | null;
}
/** The env reading: the data, and when the Worker last got it. */
export interface PowerReading extends PowerData { updated: number | null; stale: boolean }

export default defineAdapter<[PowerData]>({
  id: 'power',
  urls: ['/api/feeds/energy-charts'],
  intervalMs: 5 * 60e3,
  staleAfterMs: 75 * 60e3,
  map([f], { now }) {
    if (!f?.data) return undefined;
    const value: PowerReading = { ...f.data, updated: f.updated, stale: f.stale };
    return { env: [{ key: 'power', value, t: Date.parse(f.data.t) || f.updated || now, basis: 'observed' }] };
  },
  record: {
    name: 'Power grid (Energy-Charts)', provider: 'Energy-Charts, Fraunhofer ISE; day-ahead price Bundesnetzagentur | SMARD.de; via the Living Berlin Worker', category: 'environment',
    docs: 'https://api.energy-charts.info/', license: 'CC BY 4.0', dataType: 'JSON (15-min public net generation)',
    updateFrequency: 'the Worker polls every 15 min', limitations: 'Germany as a whole: there is no Berlin split of generation or price.',
  },
});
