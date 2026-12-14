// Real traffic for the traffic layer (web/src/layers/feeds/traffic.ts). Two connectors:
//
//  - `viz-traffic`: LIVE level of service per directed road section ("Verkehrslage"), from the VIZ Berlin GeoServer
//    (WFS layer mdh:vmzlos-step, the data behind viz.berlin.de/verkehr-in-berlin/verkehrslage). Data basis: VMZ Berlin
//    Betreibergesellschaft mbH / HERE Europe B.V., presented by the Senate Department for Mobility (SenMVKU).
//    Fields: los (3 free, 2 heavy, 1 slow, 0 jam, 7 closed), speedavg, freeflowspeed (km/h). No timestamp in the feed;
//    values changed every 1–2 min when tested, we poll every 3 min (CSV output, ~140 kB gzipped, no geometry).
//  - `viz-traffic-net`: the static network, rebuilt daily: the section geometries (same WFS, Berlin bbox, ~18,400)
//    plus "Verkehrsmengen DTVw 2023" (Geoportal Berlin WFS, dl-de/zero-2.0, ~8,300 links: average vehicles per
//    weekday Mon–Thu, both directions). Each section gets the name and volume of the nearest parallel DTVw link.
//
// Live values are sent aligned with the network's section order (one LOS char + one speed per section), so the
// browser downloads geometry once and only ~60 kB per update. Both connectors share the module's network cache;
// it is persisted in the store, so a restarted server / woken Durable Object does not refetch it.
import { USER_AGENT, getJson, type Connector } from '../core/connector.ts';
import { readCache, writeCache } from './_city.ts';
import { PolyIndex, decodePath, encodePath, midOf, type TrafficLive, type TrafficNet } from '../../../shared/traffic.ts';

const OWS = 'https://api.viz.berlin.de/geoserver/mdh/ows?service=WFS&version=2.0.0&request=GetFeature&typeNames=mdh:vmzlos-step';
// WFS 2.0 + EPSG:4326 URN: bbox axis order is lat,lon.
export const NET_URL = `${OWS}&propertyName=gid,strkat_1,freeflowspeed,geom&outputFormat=application/json&srsName=EPSG:4326&bbox=52.34,13.08,52.68,13.76,urn:ogc:def:crs:EPSG::4326`;
export const LIVE_URL = `${OWS}&propertyName=gid,los,speedavg,closed&outputFormat=csv`;
export const DTV_YEAR = 2023;
export const DTV_URL = `https://gdi.berlin.de/services/wfs/verkehrsmengen_${DTV_YEAR}?service=WFS&version=2.0.0&request=GetFeature&typeNames=verkehrsmengen_${DTV_YEAR}:dtvw${DTV_YEAR}kfz&outputFormat=application/json&srsName=EPSG:4326`;

const CACHE = 'viz-traffic-net.json';
const NET_MAX_AGE = 24 * 3600_000;
const CAT: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4 };

async function getText(url: string, timeoutMs = 30_000): Promise<string> {
  const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'gzip, br' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.text();
}

const lineOf = (g: any): number[][] | null =>
  g?.type === 'LineString' ? g.coordinates : g?.type === 'MultiLineString' ? g.coordinates.flat() : null;

/** Build the network from the two GeoJSON responses (pure, unit-tested). */
export function buildNet(losGeo: any, dtvGeo: any, builtAt = Date.now()): TrafficNet {
  const names: string[] = [];
  const nameIdx = new Map<string, number>();
  const nameOf = (s: unknown) => {
    const n = typeof s === 'string' ? s.trim() : '';
    if (!n) return -1;
    let i = nameIdx.get(n);
    if (i === undefined) { i = names.length; names.push(n); nameIdx.set(n, i); }
    return i;
  };
  const links = { name: [] as number[], dtv: [] as number[], path: [] as number[][] };
  for (const f of dtvGeo?.features ?? []) {
    const c = lineOf(f?.geometry);
    const d = Number(f?.properties?.dtvw_kfz);
    if (!c || c.length < 2 || !(d > 0)) continue;
    links.name.push(nameOf(f.properties.str_name));
    links.dtv.push(Math.round(d));
    links.path.push(encodePath(c));
  }
  const idx = new PolyIndex(links.path.map(decodePath));

  const feats = (losGeo?.features ?? [])
    .map((f: any) => ({ p: f?.properties ?? {}, c: lineOf(f?.geometry) }))
    .filter((x: any) => Number.isFinite(x.p.gid) && x.c && x.c.length >= 2)
    .sort((a: any, b: any) => a.p.gid - b.p.gid);
  if (!feats.length) throw new Error('VIZ traffic: no road sections in the network response');
  const segs: TrafficNet['segs'] = { gid: [], cat: [], ff: [], name: [], dtv: [], path: [] };
  for (const { p, c } of feats) {
    const path = encodePath(c);
    if (path.length < 4) continue;
    const m = midOf(decodePath(path));
    // sections and DTVw links follow the same road graph: nearest parallel link within 25 m
    const hit = m ? idx.nearest(m.lon, m.lat, m.dx, m.dy, 25, 0.8, false) : null;
    segs.gid.push(p.gid);
    segs.cat.push(CAT[String(p.strkat_1 ?? '')] ?? 0);
    segs.ff.push(Number.isFinite(p.freeflowspeed) ? Math.round(p.freeflowspeed) : 0);
    segs.name.push(hit ? links.name[hit.i] : -1);
    segs.dtv.push(hit ? links.dtv[hit.i] : 0);
    segs.path.push(path);
  }
  return { builtAt, dtvYear: DTV_YEAR, segs, linkCount: links.dtv.length, names };
}

export interface LosRow { gid: number; los: number | null; v: number | null; closed: boolean }

/** GeoServer CSV: "FID,gid,closed,los,speedavg" (column order taken from the header). */
export function parseLosCsv(text: string): LosRow[] {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = (lines.shift() ?? '').split(',').map((s) => s.trim().toLowerCase());
  const ig = head.indexOf('gid'), il = head.indexOf('los'), iv = head.indexOf('speedavg'), ic = head.indexOf('closed');
  if (ig < 0 || il < 0 || iv < 0) throw new Error(`VIZ traffic: unexpected CSV header "${head.join(',')}"`);
  const num = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : Number(s));
  const rows: LosRow[] = [];
  for (const l of lines) {
    const c = l.split(',');
    const gid = num(c[ig]);
    if (gid === null || !Number.isFinite(gid)) continue;
    const los = num(c[il]), v = num(c[iv]);
    rows.push({ gid, los: los !== null && Number.isFinite(los) ? los : null, v: v !== null && Number.isFinite(v) ? v : null, closed: ic >= 0 && c[ic]?.trim() === '1' });
  }
  return rows;
}

/** Align live rows with the network. `unknown` counts rows whose gid is not in the network (network out of date). */
export function alignLive(net: TrafficNet, rows: LosRow[], at: number, prev: TrafficLive | null): { live: TrafficLive; unknown: number } {
  const n = net.segs.gid.length;
  const pos = new Map<number, number>();
  net.segs.gid.forEach((g, i) => pos.set(g, i));
  const los = new Array<string>(n).fill('-');
  const v = new Array<number>(n).fill(-1);
  const counts = { free: 0, heavy: 0, slow: 0, jam: 0, closed: 0, none: 0 };
  let unknown = 0;
  for (const r of rows) {
    const i = pos.get(r.gid);
    if (i === undefined) { if (r.los !== null) unknown++; continue; }
    const l = r.closed ? 7 : r.los;
    if (l === null || ![0, 1, 2, 3, 7].includes(l)) continue;
    los[i] = String(l);
    v[i] = r.v === null ? -1 : Math.round(r.v);
  }
  for (const c of los) {
    if (c === '3') counts.free++; else if (c === '2') counts.heavy++; else if (c === '1') counts.slow++;
    else if (c === '0') counts.jam++; else if (c === '7') counts.closed++; else counts.none++;
  }
  const s = los.join('');
  const same = prev && prev.net === net.builtAt && prev.los === s && prev.v.length === n && prev.v.every((x, i) => x === v[i]);
  return { live: { net: net.builtAt, at, changedAt: same ? prev.changedAt : at, los: s, v, counts }, unknown };
}

// ---------- shared network cache ----------

let mem: TrafficNet | null = null;
let building: Promise<TrafficNet> | null = null;
let forceAfter = 0; // a forced rebuild (gid mismatch) at most once an hour

async function rebuild(): Promise<TrafficNet> {
  const [los, dtv] = await Promise.all([getJson<any>(NET_URL, 60_000), getJson<any>(DTV_URL, 60_000)]);
  const net = buildNet(los, dtv);
  const named = net.segs.name.filter((x) => x >= 0).length;
  console.log(`[viz-traffic-net] ${net.segs.gid.length} sections (${named} matched to a DTVw link), ${net.linkCount} DTVw links`);
  writeCache(CACHE, net, net.builtAt);
  return net;
}

export async function ensureNet(force = false): Promise<TrafficNet> {
  if (!mem) mem = readCache<TrafficNet>(CACHE)?.data ?? null;
  if (mem && !force && Date.now() - mem.builtAt < NET_MAX_AGE) return mem;
  if (!building) {
    building = rebuild()
      .then((n) => (mem = n))
      .catch((e) => {
        if (!mem) throw e;
        console.warn(`[viz-traffic-net] rebuild failed (${e instanceof Error ? e.message : e}), keeping the build from ${new Date(mem.builtAt).toISOString()}`);
        return mem;
      })
      .finally(() => { building = null; });
  }
  return building;
}

let last: TrafficLive | null = null;

export const vizTrafficNet: Connector<TrafficNet> = {
  id: 'viz-traffic-net',
  intervalMs: 6 * 3600_000, // checks the daily cache
  attribution: `Traffic volumes: Geoportal Berlin / Verkehrsmengen DTVw ${DTV_YEAR}, Senatsverwaltung für Mobilität, Verkehr, Klimaschutz und Umwelt (dl-de/zero-2.0)`,
  fetch: () => ensureNet(),
};

export const vizTraffic: Connector<TrafficLive> = {
  id: 'viz-traffic',
  intervalMs: 3 * 60_000,
  attribution: 'Live traffic (Verkehrslage): Verkehrsinformationszentrale Berlin (VIZ), Senatsverwaltung für Mobilität, Verkehr, Klimaschutz und Umwelt; data basis VMZ Berlin Betreibergesellschaft mbH / HERE Europe B.V.',
  async fetch() {
    let net = await ensureNet();
    const rows = parseLosCsv(await getText(LIVE_URL));
    if (!rows.length) throw new Error('VIZ traffic: empty response');
    let r = alignLive(net, rows, Date.now(), last);
    // section ids changed upstream: rebuild the network now (rate-limited) rather than tomorrow
    if (r.unknown > rows.length * 0.2 && Date.now() > forceAfter) {
      forceAfter = Date.now() + 3600_000;
      net = await ensureNet(true);
      r = alignLive(net, rows, Date.now(), last);
    }
    if (r.live.counts.none === net.segs.gid.length) throw new Error('VIZ traffic: no section has a value');
    last = r.live;
    return r.live;
  },
};

export default [vizTraffic, vizTrafficNet];
