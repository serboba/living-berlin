// Markets: Christmas markets (berlin.de "Weihnachtsmärkte" GeoJSON, CC BY; seasonal) and weekly markets
// (OpenStreetMap amenity=marketplace from the shared daily Overpass snapshot, ODbL).
// Served at /api/feeds/city-markets. Ticks hourly; berlin.de is fetched at most once per 24 h (cached on disk).
// Christmas market hours are free text: parsed best-effort into per-day ranges (_market-hours.ts); the original text is
// always sent along so the UI can show it when parsing found nothing.
import { getJson, type Connector } from '../core/connector.ts';
import { DAY_MS, HOUR_MS, berlinParts, berlinToEpoch, hoursWindow, inBBox, osmIntervals, osmSnapshot, readCache, writeCache, WINDOW_DAYS } from './_city.ts';
import { marketDayHours, seasonDays, iso } from './_market-hours.ts';

const XMAS_URL = 'https://www.berlin.de/sen/web/service/maerkte-feste/weihnachtsmaerkte/index.php/index/all.geojson?q=';
const XMAS_CACHE = 'city-xmas.json';

export interface Market {
  id: string;
  kind: 'xmas' | 'weekly';
  lon: number;
  lat: number;
  name: string;
  district?: string;
  address?: string;
  hours: string; // original opening-hours text (OSM opening_hours or berlin.de free text)
  from?: string; // season (xmas): YYYY-MM-DD
  to?: string;
  www?: string;
  notes?: string;
}

export interface MarketsData {
  xmasFetchedAt: number | null;
  osmBase: string | null;
  markets: Market[];
  /** Open intervals per market (see _city.ts): minute offsets from base, flat [s, e, flag]; null = hours unknown. */
  hours: { base: number; until: number; day: string; iv: (number[] | null)[] };
}

interface XmasRaw { features: { geometry?: { coordinates?: [number, number] }; properties?: { id?: string; data?: Record<string, string> } }[] }

let xmasMem: { at: number; data: XmasRaw } | null = null;
async function xmasRaw(): Promise<{ at: number; data: XmasRaw } | null> {
  if (xmasMem && Date.now() - xmasMem.at < DAY_MS) return xmasMem;
  xmasMem ??= readCache<XmasRaw>(XMAS_CACHE);
  if (xmasMem && Date.now() - xmasMem.at < DAY_MS) return xmasMem;
  try {
    const data = await getJson<XmasRaw>(XMAS_URL, 30_000);
    if (!Array.isArray(data?.features)) throw new Error('berlin.de: no features');
    xmasMem = { at: Date.now(), data };
    writeCache(XMAS_CACHE, data, xmasMem.at);
  } catch (e) {
    console.warn(`[city-markets] berlin.de Christmas markets: ${e instanceof Error ? e.message : e}`);
    if (!xmasMem) throw e;
  }
  return xmasMem;
}

const clip = (s: string | undefined, n: number) => {
  const t = (s ?? '').replace(/\s+\n/g, '\n').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};
const url = (s: string | undefined) => {
  const t = (s ?? '').trim();
  if (!t) return undefined;
  return /^https?:\/\//i.test(t) ? t : /^www\./i.test(t) ? `https://${t}` : undefined;
};

export async function fetchMarkets(): Promise<MarketsData> {
  const [s1, s2] = await Promise.allSettled([osmSnapshot(), xmasRaw()]);
  if (s1.status === 'rejected' && s2.status === 'rejected') throw new Error(`OSM: ${s1.reason?.message ?? s1.reason}; berlin.de: ${s2.reason?.message ?? s2.reason}`);
  // osmSnapshot() only rejects when there is no snapshot at all (it falls back to the previous one otherwise). Don't
  // publish a Christmas-only result then: the hub would keep it for the whole hourly interval and the weekly markets
  // would vanish. Failing lets the hub keep the last good data and retry within minutes.
  if (s1.status === 'rejected') throw new Error(`OSM weekly markets unavailable (${s1.reason?.message ?? s1.reason}); keeping the last good data`);
  const snap = s1.value;
  const xmas = s2.status === 'fulfilled' ? s2.value : null;
  const now = Date.now();
  const w = hoursWindow(now);
  const today = berlinParts(now);
  const seasonYear = today.mo >= 7 ? today.y : today.y - 1;
  const windowDays: string[] = [];
  for (let i = 0; i < WINDOW_DAYS; i++) {
    const p = berlinParts(berlinToEpoch(today.y, today.mo, today.d, i * 1440 + 720));
    windowDays.push(iso(p.y, p.mo, p.d));
  }

  const markets: Market[] = [];
  const iv: (number[] | null)[] = [];

  for (const f of xmas?.data.features ?? []) {
    const d = f.properties?.data;
    const c = f.geometry?.coordinates;
    const lon = c ? +c[0] : +(d?.lng ?? NaN);
    const lat = c ? +c[1] : +(d?.lat ?? NaN);
    if (!d || !Number.isFinite(lon) || !Number.isFinite(lat) || !inBBox(lon, lat)) continue;
    const days = seasonDays(d.von ?? '', d.bis ?? '', seasonYear);
    if (!days.length) continue;
    const perDay = marketDayHours(d.oeffnungszeiten ?? '', days, seasonYear);
    const daySet = new Set(days);
    let unknownInWindow = false;
    const out: number[] = [];
    windowDays.forEach((day, i) => {
      if (!daySet.has(day)) return;
      const r = perDay.get(day);
      if (!r) { if (i === 0) unknownInWindow = true; return; }
      for (const [s, e, flag] of r) out.push(i * 1440 + s, i * 1440 + e, flag);
    });
    const id = String(f.properties?.id ?? '').match(/detail\/(\d+)/)?.[1] ?? `${lon},${lat}`;
    markets.push({
      id: `xmas:${id}`,
      kind: 'xmas',
      lon, lat,
      name: clip(d.name, 120) || 'Weihnachtsmarkt',
      district: d.bezirk || undefined,
      address: [d.strasse, d.plz_ort].filter(Boolean).join(', ') || undefined,
      hours: clip(d.oeffnungszeiten, 400),
      from: days[0],
      to: days[days.length - 1],
      www: url(d.www),
      notes: clip(d.bemerkungen, 280) || undefined,
    });
    // Minutes are relative to local midnight; convert day offsets that cross a DST change via berlinToEpoch.
    iv.push(unknownInWindow ? null : fixDst(out, w.base, today));
  }

  const weekly = (snap?.markets ?? []).filter((m) => m.tags.opening_hours || m.tags.name);
  const weeklyIv = osmIntervals(weekly.map((m) => m.tags.opening_hours ?? ''), w);
  weekly.forEach((m, i) => {
    markets.push({
      id: `osm:${m.id}`,
      kind: 'weekly',
      lon: m.lon, lat: m.lat,
      name: m.tags.name || m.tags.loc_name || m.tags.official_name || 'Market',
      address: m.tags['addr:street'] ? `${m.tags['addr:street']} ${m.tags['addr:housenumber'] ?? ''}`.trim() : undefined,
      hours: m.tags.opening_hours ?? '',
      www: url(m.tags.website || m.tags['contact:website']),
    });
    iv.push(m.tags.opening_hours ? weeklyIv[i] : null);
  });

  return { xmasFetchedAt: xmas?.at ?? null, osmBase: snap?.osmBase ?? null, markets, hours: { ...w, iv } };
}

/** Day-relative minutes → minutes from `base`, exact across DST changes. */
function fixDst(flat: number[], base: number, t: { y: number; mo: number; d: number }): number[] {
  const out: number[] = [];
  for (let i = 0; i < flat.length; i += 3) {
    out.push(Math.round((berlinToEpoch(t.y, t.mo, t.d, flat[i]) - base) / 60_000), Math.round((berlinToEpoch(t.y, t.mo, t.d, flat[i + 1]) - base) / 60_000), flat[i + 2]);
  }
  return out;
}

const markets: Connector<MarketsData> = {
  id: 'city-markets',
  intervalMs: HOUR_MS,
  attribution: 'Christmas markets: Senatsverwaltung für Wirtschaft, Energie und Betriebe / berlin.de (CC BY); weekly markets: © OpenStreetMap contributors (ODbL)',
  fetch: fetchMarkets,
};

export default markets;
