// Air quality in Berlin: the state's BLUME monitoring network (Berliner Luftgüte-Messnetz, SenMVKU) via
// https://luftdaten.berlin.de/api — licence dl-de/by-2.0. Hourly values (µg/m³) for PM2.5, PM10, NO2 and O3 per
// station plus Berlin's own air-quality index (LQI, grade 1–6). BLUME's public component API leaves out some
// station/pollutant pairs (e.g. NO2 at background stations), so gaps are filled from the Umweltbundesamt Air Data API
// v4 (same stations, matched by EU code; dl-de/by-2.0). We compute the European Air Quality Index band from the
// concentrations (EEA bands, see EAQI below). Values update hourly; we poll every 20 minutes (7 small requests;
// the UBA station list once a day).
import type { Connector } from '../core/connector.ts';
import { getJsonOk, num, str } from './_nature-util.ts';

const API = 'https://luftdaten.berlin.de/api';
const UBA = 'https://luftdaten.umweltbundesamt.de/api/air-data/v4';
const STATIONS_TTL = 24 * 3_600_000;
/** UBA v4 component ids. */
const UBA_COMPONENT: Record<number, Pollutant> = { 9: 'pm25', 1: 'pm10', 5: 'no2', 3: 'o3' };

export type Pollutant = 'pm25' | 'pm10' | 'no2' | 'o3';
export const POLLUTANTS: Pollutant[] = ['pm25', 'pm10', 'no2', 'o3'];
/** BLUME component codes for the hourly means. */
const COMPONENT: Record<Pollutant, string> = { pm25: 'pm2_1h', pm10: 'pm10_1h', no2: 'no2_1h', o3: 'o3_1h' };

/**
 * European Air Quality Index band upper limits in µg/m³ (EEA, revised index aligned with the WHO 2021 guidelines):
 * Good, Fair, Moderate, Poor, Very poor; anything above the last limit is Extremely poor (band 6).
 * Applied to hourly values here (the EEA uses 24-h running means for PM; BLUME's hourly PM is a close proxy).
 */
export const EAQI: Record<Pollutant, number[]> = {
  pm25: [5, 15, 50, 90, 140],
  pm10: [15, 45, 120, 195, 270],
  no2: [10, 25, 60, 100, 150],
  o3: [60, 100, 120, 160, 180],
};
export const EAQI_LABELS = ['Good', 'Fair', 'Moderate', 'Poor', 'Very poor', 'Extremely poor'];

/** EAQI band 1..6 for one pollutant concentration. */
export function eaqiBand(p: Pollutant, v: number | null): number | null {
  if (v === null || !Number.isFinite(v) || v < 0) return null;
  const lim = EAQI[p];
  for (let i = 0; i < lim.length; i++) if (v <= lim[i]) return i + 1;
  return 6;
}

export interface AirStation {
  code: string; // "mc010"
  euCode: string | null; // "DEBE010"
  name: string; // "Wedding"
  type: string; // background | traffic | suburb
  address: string | null;
  lon: number;
  lat: number;
  t: string | null; // ISO end of the hour of the newest value
  pm25: number | null; // µg/m³, 1-h mean
  pm10: number | null;
  no2: number | null;
  o3: number | null;
  lqi: number | null; // Berlin LQI grade 1 (very good) .. 6 (very poor)
  aqi: number | null; // EAQI band 1..6 (worst pollutant)
  dominant: Pollutant | null; // pollutant that sets the band
  /** Which network delivered each value: BLUME directly, or UBA (same station, filled gap). */
  src: Partial<Record<Pollutant, 'BLUME' | 'UBA'>>;
}

export interface AirData {
  t: string | null; // newest hour in the data
  stations: AirStation[];
  /** City-wide summary: worst band among stations reporting in the newest hour, and per-pollutant medians. */
  city: { aqi: number | null; label: string | null; worst: string | null; median: Record<Pollutant, number | null>; reporting: number };
}

type StationMeta = Omit<AirStation, 't' | Pollutant | 'lqi' | 'aqi' | 'dominant' | 'src'>;

export function normalizeStationList(list: any[]): StationMeta[] {
  const out: StationMeta[] = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (!s?.active || s.measuringEnd) continue;
    const lon = num(s.lng), lat = num(s.lat), code = str(s.code);
    if (lon === null || lat === null || !code) continue;
    out.push({
      code,
      euCode: str(s.codeEu),
      name: (str(s.name) ?? code).replace(/^\d+\s+/, ''),
      type: Array.isArray(s.stationgroups) && s.stationgroups.length ? String(s.stationgroups[0]) : 'other',
      address: str(s.address),
      lon,
      lat,
    });
  }
  return out;
}

/** Latest value per station from a BLUME /components/{code}/data response. */
export function latestByStation(rows: any[]): Map<string, { t: number; v: number }> {
  const m = new Map<string, { t: number; v: number }>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const st = str(r?.station), v = num(r?.value), t = Date.parse(r?.datetime);
    if (!st || v === null || !Number.isFinite(t)) continue;
    const cur = m.get(st);
    if (!cur || t > cur.t) m.set(st, { t, v });
  }
  return m;
}

/** Latest LQI grade per station from /lqis/data. */
export function lqiByStation(rows: any[]): Map<string, { t: number; v: number }> {
  const m = new Map<string, { t: number; v: number }>();
  for (const s of Array.isArray(rows) ? rows : []) {
    for (const r of Array.isArray(s?.data) ? s.data : []) {
      if (r?.component !== 'lqi') continue;
      const st = str(r.station) ?? str(s.station), v = num(r.value), t = Date.parse(r.datetime);
      if (!st || v === null || !Number.isFinite(t)) continue;
      const cur = m.get(st);
      if (!cur || t > cur.t) m.set(st, { t, v });
    }
  }
  return m;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/** Milliseconds offset of Europe/Berlin from UTC at instant `ms`. */
function berlinOffset(ms: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

/** "2026-12-13 17:00:00" in Berlin local time (CET/CEST) → ms epoch. */
export function berlinLocalMs(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const t = guess - berlinOffset(guess);
  return guess - berlinOffset(t);
}

/** UBA station list → EU code ("DEBE010") → UBA station id ("121"). */
export function ubaIdsByEuCode(j: any): Map<string, string> {
  const m = new Map<string, string>();
  for (const [id, row] of Object.entries<any>(j?.data ?? {})) {
    if (Array.isArray(row) && typeof row[1] === 'string' && row[1].startsWith('DEBE') && !row[6]) m.set(row[1], String(id));
  }
  return m;
}

/** UBA v4 /airquality response → per UBA station id: latest value per pollutant. */
export function ubaLatest(j: any): Map<string, Partial<Record<Pollutant, { t: number; v: number }>>> {
  const out = new Map<string, Partial<Record<Pollutant, { t: number; v: number }>>>();
  for (const [id, hours] of Object.entries<any>(j?.data ?? {})) {
    const rec: Partial<Record<Pollutant, { t: number; v: number }>> = {};
    for (const row of Object.values<any>(hours ?? {})) {
      if (!Array.isArray(row)) continue;
      const t = berlinLocalMs(String(row[0])); // end of the hour
      if (!Number.isFinite(t)) continue;
      for (const c of row.slice(3)) {
        if (!Array.isArray(c)) continue;
        const p = UBA_COMPONENT[c[0]], v = num(c[1]);
        if (!p || v === null) continue;
        if (!rec[p] || t > rec[p]!.t) rec[p] = { t, v };
      }
    }
    out.set(id, rec);
  }
  return out;
}

/** Combine station metadata, component values and LQI into AirData. Values older than 3 h are dropped. */
export function buildAir(
  stations: StationMeta[],
  comps: Record<Pollutant, Map<string, { t: number; v: number }>>,
  lqi: Map<string, { t: number; v: number }>,
  nowMs = Date.now(),
  uba?: { ids: Map<string, string>; latest: Map<string, Partial<Record<Pollutant, { t: number; v: number }>>> },
): AirData {
  const maxAge = 3 * 3_600_000;
  const out: AirStation[] = [];
  let newest = 0;
  for (const s of stations) {
    const st: AirStation = { ...s, t: null, pm25: null, pm10: null, no2: null, o3: null, lqi: null, aqi: null, dominant: null, src: {} };
    const ubaRec = uba && s.euCode ? uba.latest.get(uba.ids.get(s.euCode) ?? '') : undefined;
    let tMax = 0;
    for (const p of POLLUTANTS) {
      let x = comps[p].get(s.code), from: 'BLUME' | 'UBA' = 'BLUME';
      if (!x || nowMs - x.t > maxAge) { x = ubaRec?.[p]; from = 'UBA'; }
      if (!x || nowMs - x.t > maxAge) continue;
      st[p] = x.v;
      st.src[p] = from;
      tMax = Math.max(tMax, x.t);
    }
    const l = lqi.get(s.code);
    if (l && nowMs - l.t <= maxAge) st.lqi = l.v;
    for (const p of POLLUTANTS) {
      const b = eaqiBand(p, st[p]);
      if (b !== null && (st.aqi === null || b > st.aqi)) { st.aqi = b; st.dominant = p; }
    }
    if (tMax) { st.t = new Date(tMax).toISOString(); newest = Math.max(newest, tMax); }
    if (st.t || st.lqi !== null) out.push(st);
  }
  const fresh = out.filter((s) => s.t && Date.parse(s.t) >= newest - 3_600_000 && s.aqi !== null);
  const worst = fresh.reduce<AirStation | null>((w, s) => (!w || (s.aqi ?? 0) > (w.aqi ?? 0) ? s : w), null);
  const med = {} as Record<Pollutant, number | null>;
  for (const p of POLLUTANTS) med[p] = median(fresh.map((s) => s[p]).filter((v): v is number => v !== null));
  return {
    t: newest ? new Date(newest).toISOString() : null,
    stations: out,
    city: {
      aqi: worst?.aqi ?? null,
      label: worst?.aqi ? EAQI_LABELS[worst.aqi - 1] : null,
      worst: worst?.name ?? null,
      median: med,
      reporting: fresh.length,
    },
  };
}

let stationCache: { at: number; list: StationMeta[] } | null = null;
let ubaIds: { at: number; ids: Map<string, string> } | null = null;

/** UBA v4 query window: the last 3 hours in Berlin local time (hours are 1..24, "24" = midnight end). */
function ubaWindow(nowMs: number): string {
  const part = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour + 1 };
  };
  const a = part(nowMs - 3 * 3_600_000), b = part(nowMs);
  return `date_from=${a.date}&time_from=${a.hour}&date_to=${b.date}&time_to=${b.hour}`;
}

const blume: Connector<AirData> = {
  id: 'air-quality',
  intervalMs: 20 * 60_000,
  attribution: 'Air quality: Berliner Luftgüte-Messnetz (BLUME), SenMVKU Berlin; Umweltbundesamt, Daten der Länder und des Bundes (dl-de/by-2.0)',
  async fetch() {
    if (!stationCache || Date.now() - stationCache.at > STATIONS_TTL) {
      const list = normalizeStationList(await getJsonOk<any[]>(`${API}/stations`));
      if (list.length) stationCache = { at: Date.now(), list };
    }
    if (!stationCache) throw new Error('no active BLUME stations');
    const comps = {} as Record<Pollutant, Map<string, { t: number; v: number }>>;
    for (const p of POLLUTANTS) comps[p] = latestByStation(await getJsonOk<any[]>(`${API}/components/${COMPONENT[p]}/data`));
    let lqi = new Map<string, { t: number; v: number }>();
    try { lqi = lqiByStation(await getJsonOk<any[]>(`${API}/lqis/data`)); } catch (e) { console.warn('[air-quality] lqi:', e instanceof Error ? e.message : e); }
    let uba: Parameters<typeof buildAir>[4];
    try {
      if (!ubaIds || Date.now() - ubaIds.at > STATIONS_TTL) ubaIds = { at: Date.now(), ids: ubaIdsByEuCode(await getJsonOk(`${UBA}/stations/json?lang=en`, 30_000)) };
      uba = { ids: ubaIds.ids, latest: ubaLatest(await getJsonOk(`${UBA}/airquality/json?${ubaWindow(Date.now())}&lang=en`, 30_000)) };
    } catch (e) {
      console.warn('[air-quality] UBA gap fill:', e instanceof Error ? e.message : e);
    }
    const d = buildAir(stationCache.list, comps, lqi, Date.now(), uba);
    if (!d.stations.length) throw new Error('no recent BLUME measurements');
    return d;
  },
};

export default blume;
