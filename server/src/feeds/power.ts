// German power grid right now: Energy-Charts (Fraunhofer ISE), https://api.energy-charts.info — CC BY 4.0.
// Public net electricity generation by source (15-min), renewable share of load, and the current day-ahead price
// (Bundesnetzagentur | SMARD.de, CC BY 4.0). National (DE) values: there is no Berlin split.
// The API is rate limited per IP and endpoint (≈2 requests/min); we make 2 requests every 15 minutes and always pass
// `start` to keep responses small.
import type { Connector } from '../core/connector.ts';
import { getJsonOk, num, str } from './_nature-util.ts';

const API = 'https://api.energy-charts.info';

export type SourceKind = 'wind' | 'solar' | 'hydro' | 'biomass' | 'lignite' | 'coal' | 'gas' | 'oil' | 'other';

/** Energy-Charts production type → our groups. Anything else (trading, storage consumption, load) is ignored. */
const GROUP: Record<string, SourceKind> = {
  'Wind onshore': 'wind',
  'Wind offshore': 'wind',
  Solar: 'solar',
  'Hydro Run-of-River': 'hydro',
  'Hydro water reservoir': 'hydro',
  'Hydro pumped storage': 'hydro',
  Biomass: 'biomass',
  'Fossil brown coal / lignite': 'lignite',
  'Fossil hard coal': 'coal',
  'Fossil gas': 'gas',
  'Fossil coal-derived gas': 'gas',
  'Fossil oil': 'oil',
  Geothermal: 'other',
  Waste: 'other',
  Others: 'other',
};
export const KIND_LABEL: Record<SourceKind, string> = {
  wind: 'Wind', solar: 'Solar', hydro: 'Hydro', biomass: 'Biomass', lignite: 'Lignite', coal: 'Hard coal', gas: 'Gas', oil: 'Oil', other: 'Other',
};
export const RENEWABLE: SourceKind[] = ['wind', 'solar', 'hydro', 'biomass'];

export interface PowerData {
  t: string; // ISO start of the 15-min slot
  mix: { kind: SourceKind; label: string; mw: number }[]; // sorted by mw desc
  generationMw: number;
  loadMw: number | null;
  renewableShareLoad: number | null; // % (Energy-Charts "Renewable share of load")
  renewableShareGen: number | null; // %
  windMw: number;
  solarMw: number;
  /** Renewable share of load for the last hours: [ms epoch, %]. */
  history: [number, number][];
  price: { eurMwh: number; t: string; validUntil: string | null } | null;
}

/** Normalise /public_power: take the newest slot where load and onshore wind are both reported. */
export function normalizePower(j: any): Omit<PowerData, 'price'> {
  const ts: number[] = Array.isArray(j?.unix_seconds) ? j.unix_seconds : [];
  const types: { name: string; data: (number | null)[] }[] = Array.isArray(j?.production_types) ? j.production_types : [];
  const byName = new Map(types.map((p) => [p.name, p.data]));
  const load = byName.get('Load') ?? [];
  const wind = byName.get('Wind onshore') ?? [];
  let i = ts.length - 1;
  while (i >= 0 && (num(load[i]) === null || num(wind[i]) === null)) i--;
  if (i < 0) throw new Error('no complete generation slot in Energy-Charts response');
  const sums = new Map<SourceKind, number>();
  for (const p of types) {
    const k = GROUP[p.name];
    const v = num(p.data?.[i]);
    if (!k || v === null || v <= 0) continue;
    sums.set(k, (sums.get(k) ?? 0) + v);
  }
  const mix = [...sums.entries()].map(([kind, mw]) => ({ kind, label: KIND_LABEL[kind], mw: Math.round(mw) })).sort((a, b) => b.mw - a.mw);
  const share = byName.get('Renewable share of load') ?? [];
  const history: [number, number][] = [];
  for (let k = 0; k <= i; k++) { const v = num(share[k]); if (v !== null) history.push([ts[k] * 1000, v]); }
  return {
    t: new Date(ts[i] * 1000).toISOString(),
    mix,
    generationMw: mix.reduce((s, m) => s + m.mw, 0),
    loadMw: num(load[i]) !== null ? Math.round(load[i] as number) : null,
    renewableShareLoad: num(share[i]),
    renewableShareGen: num(byName.get('Renewable share of generation')?.[i]),
    windMw: sums.get('wind') ?? 0,
    solarMw: sums.get('solar') ?? 0,
    history: history.slice(-24),
  };
}

/** Normalise /v2/price_current. */
export function normalizePrice(j: any): PowerData['price'] {
  const row = Array.isArray(j?.data) ? j.data[j.data.length - 1] : null;
  const v = num(row?.values?.day_ahead_price);
  const t = str(row?.timestamp);
  if (v === null || !t) return null;
  const vu = str(j?.attributes?.valid_until);
  return { eurMwh: v, t: new Date(t).toISOString(), validUntil: vu ? new Date(vu).toISOString() : null };
}

const energyCharts: Connector<PowerData> = {
  id: 'energy-charts',
  intervalMs: 15 * 60_000,
  attribution: 'Power mix: Energy-Charts.info (Fraunhofer ISE), CC BY 4.0; prices: Bundesnetzagentur | SMARD.de, CC BY 4.0',
  async fetch() {
    // `start` as a plain date (the API mis-handles encoded date-times): the Berlin calendar day of six hours ago,
    // i.e. today's data, plus yesterday evening's just after midnight (≈10–20 KB).
    const start = new Date(Date.now() - 6 * 3_600_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const power = normalizePower(await getJsonOk(`${API}/public_power?country=de&start=${start}`, 30_000));
    let price: PowerData['price'] = null;
    try { price = normalizePrice(await getJsonOk(`${API}/v2/price_current?bzn=DE-LU`)); } catch (e) { console.warn('[energy-charts] price:', e instanceof Error ? e.message : e); }
    return { ...power, price };
  },
};

export default energyCharts;
