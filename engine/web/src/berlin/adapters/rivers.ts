// River and canal levels: PEGELONLINE gauges in Berlin (Spree, Havel, Landwehrkanal, Dahme, canals) → the engine's
// `gauge` kind (layer "Buoys, tides & currents"; the card lists `props.readings`). Server side: server/src/feeds/rivers.ts.
//
// The engine's water level (env `tide`, read in main.ts sky() into U.uTide) is NOT driven from these gauges, on purpose:
// uTide moves the open-sea plane (a 260 km sheet at that height) and the mirror plane of the reflections. Berlin's bake
// has no sea and no tidal water (its rivers are baked at their own surface, ~29–35 m NHN), so setting uTide to a river
// level (or an exaggerated deviation) would raise that sheet through the low parts of the city. The level and its
// deviation from the mean are shown on each gauge's card instead, as real centimetres.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

type GaugeState = 'low' | 'normal' | 'high' | 'unknown';
/** Mirrors `Gauge` in server/src/feeds/rivers.ts (the fields used here). */
interface Gauge {
  id: string; name: string; place: string; water: string; waterCode: string; waterLong: string; km: number | null;
  lon: number; lat: number; t: string; level: number; state: GaugeState;
  mw: number | null; mnw: number | null; mhw: number | null; nnw: number | null; hhw: number | null;
  gaugeZero: number | null; surface: number | null; trendCmH: number | null; trend: 'rising' | 'falling' | 'steady' | null;
  history: [number, number][]; lock: string | null; side: 'upper' | 'lower' | null;
}
interface WaterTemp { station: string; water: string; value: number; t: string; distanceKm: number }
/** Mirrors `RiversData` in server/src/feeds/rivers.ts. */
interface RiversData { gauges: Gauge[]; waterTemp: WaterTemp | null }

const signed = (v: number, unit: string) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)} ${unit}`;
const STATE: Record<GaugeState, string> = { low: 'Low (below mean low water)', normal: 'Normal', high: 'High (above mean high water)', unknown: 'Unknown' };

export function gaugeEntity(g: Gauge, pair: Gauge | undefined, temp: WaterTemp | null, expires: number): Entity {
  const r: { name: string; value: string; unit?: string }[] = [];
  r.push({ name: 'Water level', value: String(g.level), unit: 'cm above gauge zero' });
  if (g.mw != null) r.push({ name: 'Compared with mean', value: `${signed(g.level - g.mw, 'cm')} (mean ${g.mw} cm)` });
  if (g.mnw != null && g.mhw != null) r.push({ name: 'Usual range', value: `${g.mnw}–${g.mhw} cm (mean low to mean high water)` });
  r.push({ name: 'State', value: STATE[g.state] ?? g.state });
  if (g.trend) r.push({ name: 'Trend', value: g.trendCmH != null && g.trend !== 'steady' ? `${g.trend[0].toUpperCase()}${g.trend.slice(1)}, ${signed(Math.round(g.trendCmH * 10) / 10, 'cm/h')}` : `${g.trend[0].toUpperCase()}${g.trend.slice(1)}` });
  if (g.surface != null) r.push({ name: 'Water surface', value: `${g.surface.toFixed(2)} m above sea level` });
  // the two sides of a lock: the step the boats are lifted
  if (pair && g.surface != null && pair.surface != null) {
    const head = Math.abs(g.surface - pair.surface);
    r.push({ name: 'Lock step', value: `${head.toFixed(2)} m between upper and lower water` });
  }
  if (g.hhw != null) r.push({ name: 'Highest on record', value: String(g.hhw), unit: 'cm' });
  if (temp) r.push({ name: 'Water temperature', value: `${temp.value} °C (${temp.water} at ${temp.station}, ${Math.round(temp.distanceKm)} km away)` });
  const side = g.side === 'upper' ? ' (upper water)' : g.side === 'lower' ? ' (lower water)' : '';
  return {
    id: 'rivers:' + g.id, kind: 'gauge', source: 'rivers', basis: 'observed',
    label: `${g.water} at ${g.place.replace(/ (OP|UP)$/, '')}${side}`,
    lat: g.lat, lon: g.lon, alt: g.surface ?? undefined, t: Date.parse(g.t), expires,
    props: { readings: r, gauge: g.name, waterway: g.waterLong, ...(g.km != null ? { riverKm: g.km } : {}) },
  };
}

export default defineAdapter<[RiversData]>({
  id: 'rivers',
  urls: ['/api/feeds/pegelonline'],
  intervalMs: 5 * 60e3, // the Worker polls PEGELONLINE every 15 min (gauges report every 15 min)
  staleAfterMs: 75 * 60e3,
  map([f], { now }) {
    if (!f?.data) return f ? { entities: [] } : undefined;
    const { gauges, waterTemp } = f.data, exp = now + 2 * 3600e3;
    const pairOf = (g: Gauge) => (g.lock ? gauges.find((o) => o !== g && o.lock === g.lock && o.waterCode === g.waterCode) : undefined);
    return { entities: gauges.map((g) => gaugeEntity(g, pairOf(g), waterTemp, exp)) };
  },
  record: {
    name: 'River and canal levels (PEGELONLINE)', provider: 'Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), PEGELONLINE, via the Living Berlin Worker', category: 'water',
    docs: 'https://www.pegelonline.wsv.de/webservice/guideRestapi', license: 'dl-de/zero-2.0 (no conditions; credited anyway)', dataType: 'REST JSON',
    updateFrequency: 'gauges report every 15 min; the Worker polls the station list every 15 min (one request) and grows the 6 h trend itself',
    limitations: 'Federal waterways only (Spree, Havel, Landwehrkanal, Dahme, canals). The scene\'s water surface stays at its baked height; real levels are on the cards.',
  },
});
