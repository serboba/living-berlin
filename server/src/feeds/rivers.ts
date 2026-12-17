// River and canal water levels in Berlin: PEGELONLINE (Wasserstraßen- und Schifffahrtsverwaltung des Bundes, WSV).
// https://www.pegelonline.wsv.de/webservice/guideRestapi — licence DL-DE->Zero-2.0 (no attribution required; we credit
// anyway). Gauges report every 15 minutes, so we poll every 15 minutes with ONE request: the station list (current value
// and the characteristic values MNW/MW/MHW). The 6-hour history for the trend is grown from those polls; a gauge's own
// history is only downloaded when we have none or a gap (first start, a long sleep), not on every poll.
import type { Connector } from '../core/connector.ts';
import { BERLIN, distM, inBerlin } from '../../../shared/geo.ts';
import { getJsonOk, num, sleep, slopePerHour, str, titleCase } from './_nature-util.ts';

const BASE = 'https://www.pegelonline.wsv.de/webservices/rest-api/v2';
const LIST_URL = `${BASE}/stations.json?latitude=${BERLIN.center.lat}&longitude=${BERLIN.center.lon}&radius=40&includeTimeseries=true&includeCurrentMeasurement=true&includeCharacteristicValues=true`;
const HISTORY_HOURS = 6;

/** Common names for the federal waterway codes inside Berlin. */
const WATER_NAMES: Record<string, string> = {
  SOW: 'Spree', // Spree-Oder-Wasserstraße
  LWK: 'Landwehrkanal',
  BSK: 'Berlin-Spandau Canal', // Berlin-Spandauer Schifffahrtskanal
  HOW: 'Havel', // Havel-Oder-Wasserstraße
  UHW: 'Havel', // Untere Havel-Wasserstraße
  TeK: 'Teltow Canal',
  DAW: 'Dahme',
  HvK: 'Havel Canal',
  SPK: 'Spree Canal',
};

export type GaugeState = 'low' | 'normal' | 'high' | 'unknown';

export interface Gauge {
  id: string; // PEGELONLINE uuid
  name: string; // "Berlin-Mühlendamm UP"
  place: string; // "Mühlendamm"
  water: string; // "Spree"
  waterCode: string; // "SOW"
  waterLong: string; // "Spree-Oder-Wasserstraße"
  km: number | null; // river kilometre
  lon: number;
  lat: number;
  t: string; // ISO time of the current measurement
  level: number; // cm above gauge zero
  state: GaugeState; // PEGELONLINE's stateMnwMhw: low (< MNW), normal, high (> MHW)
  mw: number | null; // mean water level (cm), from characteristic values
  mnw: number | null; // mean low water
  mhw: number | null; // mean high water
  nnw: number | null; // lowest ever
  hhw: number | null; // highest ever
  gaugeZero: number | null; // m above sea level (NHN)
  surface: number | null; // water surface in m NHN (gaugeZero + level)
  trendCmH: number | null; // cm per hour over the last ~2 h
  trend: 'rising' | 'falling' | 'steady' | null;
  history: [number, number][]; // [ms epoch, cm] last 6 h, 15-min steps
  lock: string | null; // lock/weir pair key when the gauge is one side of a lock ("Mühlendamm")
  side: 'upper' | 'lower' | null; // OP = Oberpegel (upper water), UP = Unterpegel (lower water)
}

export interface WaterTemp { station: string; water: string; value: number; t: string; distanceKm: number }

export interface RiversData { gauges: Gauge[]; waterTemp: WaterTemp | null }

function charValue(ts: any, short: string): number | null {
  const c = Array.isArray(ts?.characteristicValues) ? ts.characteristicValues.find((v: any) => v?.shortname === short) : null;
  return num(c?.value);
}

function stateOf(s: unknown): GaugeState {
  return s === 'low' || s === 'normal' || s === 'high' ? s : 'unknown';
}

export function trendOf(history: [number, number][], nowMs: number): { cmH: number | null; trend: Gauge['trend'] } {
  const recent = history.filter(([t]) => t >= nowMs - 2.25 * 3_600_000);
  const cmH = slopePerHour(recent);
  if (cmH === null) return { cmH: null, trend: null };
  const r = Math.round(cmH * 10) / 10;
  return { cmH: r, trend: Math.abs(cmH) < 0.4 ? 'steady' : cmH > 0 ? 'rising' : 'falling' };
}

/** Normalise the PEGELONLINE station list to the gauges inside the Berlin bounds (no history yet). */
export function normalizeStations(list: any[]): { gauges: Gauge[]; waterTemp: WaterTemp | null } {
  const gauges: Gauge[] = [];
  let waterTemp: WaterTemp | null = null;
  for (const s of Array.isArray(list) ? list : []) {
    const lon = num(s?.longitude), lat = num(s?.latitude);
    if (lon === null || lat === null) continue;
    const series: any[] = Array.isArray(s.timeseries) ? s.timeseries : [];
    // Water temperature: nearest station with a WT series (Berlin itself has none in PEGELONLINE; Potsdam does).
    const wt = series.find((t) => t?.shortname === 'WT');
    const wtv = num(wt?.currentMeasurement?.value);
    const dKm = distM(lon, lat, BERLIN.center.lon, BERLIN.center.lat) / 1000;
    if (wtv !== null && dKm < 30 && (!waterTemp || dKm < waterTemp.distanceKm) && str(wt.currentMeasurement.timestamp)) {
      waterTemp = {
        station: titleCase(str(s.longname) ?? str(s.shortname) ?? '?'),
        water: WATER_NAMES[s.water?.shortname] ?? titleCase(str(s.water?.longname) ?? ''),
        value: wtv,
        t: new Date(wt.currentMeasurement.timestamp).toISOString(),
        distanceKm: Math.round(dKm * 10) / 10,
      };
    }
    if (!inBerlin(lon, lat)) continue;
    const w = series.find((t) => t?.shortname === 'W');
    const cm = w?.currentMeasurement;
    const level = num(cm?.value);
    if (!w || level === null || !str(cm?.timestamp)) continue;
    const name = titleCase(str(s.longname) ?? str(s.shortname) ?? '?').replace(/ (Op|Up)$/i, (m) => m.toUpperCase());
    const side = / OP$/i.test(s.shortname ?? '') ? 'upper' : / UP$/i.test(s.shortname ?? '') ? 'lower' : null;
    const base = name.replace(/ (OP|UP)$/, '');
    const place = base.replace(/^Berlin-/, '');
    const gz = num(w.gaugeZero?.value);
    const code = str(s.water?.shortname) ?? '';
    gauges.push({
      id: String(s.uuid),
      name,
      place,
      water: WATER_NAMES[code] ?? titleCase(str(s.water?.longname) ?? code),
      waterCode: code,
      waterLong: titleCase(str(s.water?.longname) ?? code),
      km: num(s.km),
      lon,
      lat,
      t: new Date(cm.timestamp).toISOString(),
      level,
      state: stateOf(cm.stateMnwMhw),
      mw: charValue(w, 'MW'),
      mnw: charValue(w, 'MNW'),
      mhw: charValue(w, 'MHW'),
      nnw: charValue(w, 'NNW'),
      hhw: charValue(w, 'HHW'),
      gaugeZero: gz,
      surface: gz !== null ? Math.round((gz + level / 100) * 1000) / 1000 : null,
      trendCmH: null,
      trend: null,
      history: [],
      lock: side ? place : null,
      side,
    });
  }
  // A lock key only makes sense when both sides are present.
  const sides = new Map<string, Set<string>>();
  for (const g of gauges) if (g.lock) (sides.get(g.lock) ?? sides.set(g.lock, new Set()).get(g.lock)!).add(g.side!);
  for (const g of gauges) if (g.lock && sides.get(g.lock)!.size < 2) { g.lock = null; }
  gauges.sort((a, b) => a.name.localeCompare(b.name));
  return { gauges, waterTemp };
}

export function normalizeHistory(rows: any[]): [number, number][] {
  const out: [number, number][] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = Date.parse(r?.timestamp), v = num(r?.value);
    if (Number.isFinite(t) && v !== null) out.push([t, v]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const pegelonline: Connector<RiversData> = {
  id: 'pegelonline',
  intervalMs: 15 * 60_000,
  attribution: 'Water levels: PEGELONLINE, Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), DL-DE Zero 2.0',
  async fetch(prev) {
    const { gauges, waterTemp } = normalizeStations(await getJsonOk<any[]>(LIST_URL, 30_000));
    if (!gauges.length) throw new Error('no PEGELONLINE gauges inside Berlin');
    const now = Date.now(), before = new Map((prev?.gauges ?? []).map((g) => [g.id, g.history ?? []]));
    for (const g of gauges) {
      let h = grow(before.get(g.id) ?? [], [Date.parse(g.t), g.level], now);
      if (needsBackfill(h, now)) {
        try {
          h = normalizeHistory(await getJsonOk<any[]>(`${BASE}/stations/${g.id}/W/measurements.json?start=PT${HISTORY_HOURS}H`, 15_000));
        } catch (e) {
          console.warn(`[pegelonline] history for ${g.name}: ${e instanceof Error ? e.message : e}`);
        }
        await sleep(150);
      }
      g.history = h;
      const tr = trendOf(h, now);
      g.trendCmH = tr.cmH;
      g.trend = tr.trend;
    }
    return { gauges, waterTemp };
  },
};

/** Add the current reading to the kept history and drop what is older than the window. */
export function grow(history: [number, number][], point: [number, number], nowMs: number): [number, number][] {
  const out = history.filter(([t]) => t >= nowMs - HISTORY_HOURS * 3_600_000 && t !== point[0]);
  if (Number.isFinite(point[0])) out.push(point);
  return out.sort((a, b) => a[0] - b[0]);
}

/** Download a gauge's history only when the kept one cannot give a trend: too short, or with a gap of over an hour. */
export function needsBackfill(history: [number, number][], nowMs: number): boolean {
  if (history.length < 3 || history[0][0] > nowMs - 2 * 3_600_000) return true;
  for (let i = 1; i < history.length; i++) if (history[i][0] - history[i - 1][0] > 3_600_000) return true;
  return false;
}

export default pegelonline;
