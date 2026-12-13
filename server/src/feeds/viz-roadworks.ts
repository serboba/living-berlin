// Roadworks, closures and hazards in Berlin from the Verkehrsinformationszentrale Berlin (VIZ).
//
// Dataset "Baustellen, Sperrungen und sonstige Störungen von besonderem verkehrlichem Interesse" on daten.berlin.de,
// licence dl-de/by-2.0, attribution text as given there: "Digitale Plattform Stadtverkehr Berlin / [dataset title]".
// It lists exactly two GeoJSON files, both used here:
//   - baustellen_sperrungen_tic.json: Landesmeldestelle, the complete set (closures, roadworks, hazards);
//   - baustellen_sperrungen_viz.json: Verkehrsredaktion, a curated subset with details (severity, lanes, direction).
// Curated items replace their Landesmeldestelle twin (matched by `lms_id`). `meldungen_berlin.json` (the file
// viz.berlin.de itself loads) is NOT listed in the dataset, so its licence is unclear and it is not used.
// The files are regenerated every few minutes; we poll every 5 min.
import { getJson, type Connector } from '../core/connector.ts';
import { inBerlin } from '../../../shared/geo.ts';

const TIC = 'https://api.viz.berlin.de/tic3/baustellen_sperrungen_tic.json';
const VIZ = 'https://api.viz.berlin.de/daten/baustellen_sperrungen_viz.json';

export type RoadKind = 'closure' | 'roadworks' | 'hazard' | 'disruption';
export type Severity = 'full' | 'direction' | 'partial' | null;

export interface RoadEvent {
  id: string;
  kind: RoadKind;
  /** full = Vollsperrung, direction = one direction closed, partial = lanes reduced / no full closure (curated only) */
  severity: Severity;
  street: string;
  section: string | null;
  direction: string | null; // "both directions" / "one direction" / "towards X", from the feed
  text: string; // message text from the feed, whitespace-normalised
  from: string | null; // ISO 8601 with offset
  to: string | null;
  lanes: [number, number] | null; // [closed, total]
  point: [number, number] | null;
  lines: number[][]; // flat [lon, lat, lon, lat, ...] per LineString
  updated: string | null; // feed `tstore`
  src: 'viz' | 'tic';
}

export interface RoadData {
  events: RoadEvent[];
  counts: { closure: number; roadworks: number; hazard: number; disruption: number; future: number; expired: number };
}

/** Offset (minutes) of Europe/Berlin from UTC at the given UTC instant. */
function berlinOffsetMin(utcMs: number): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(utcMs)).reduce<Record<string, string>>((o, x) => ((o[x.type] = x.value), o), {});
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - utcMs) / 60_000;
}
const pad = (n: number) => String(Math.abs(n)).padStart(2, '0');

/** Berlin wall-clock time → ISO string with the correct offset. */
export function berlinIso(y: number, mo: number, d: number, h = 0, mi = 0): string {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let off = berlinOffsetMin(guess - 60 * 60_000);
  off = berlinOffsetMin(guess - off * 60_000);
  const sign = off >= 0 ? '+' : '-';
  return `${y}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:00${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
}

/** Parses "31.12.2026 23:59", "2025-07-09T07:00" (Berlin local) and ISO strings with an offset. */
export function parseVizTime(s: unknown): string | null {
  if (typeof s !== 'string' || !s.trim()) return null;
  const t = s.trim();
  let m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (m) return berlinIso(+m[3], +m[2], +m[1], +(m[4] ?? 0), +(m[5] ?? 0));
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
  if (m) return berlinIso(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
  const d = Date.parse(t);
  return Number.isFinite(d) ? t : null;
}

/** Plain text: strip tags/entities, normalise whitespace, keep line breaks as " · ". */
export function cleanText(s: unknown): string {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ')
    .slice(0, 600);
}

function kindOf(subtype: unknown, icon: unknown): RoadKind {
  const s = String(subtype ?? '').toLowerCase();
  const i = String(icon ?? '').toLowerCase();
  if (s === 'sperrung' || i === 'sperrung') return 'closure';
  if (s === 'baustelle' || s === 'bauarbeiten' || i === 'baustelle') return 'roadworks';
  if (s === 'gefahr' || i === 'warnung') return 'hazard';
  return 'disruption';
}

function severityOf(sev: unknown): Severity {
  const s = String(sev ?? '').toLowerCase();
  if (s === 'vollsperrung') return 'full';
  if (s === 'fahrtrichtungssperrung') return 'direction';
  if (s === 'keine sperrung') return 'partial';
  return null;
}

function directionOf(dir: unknown, section: string): string | null {
  const d = String(dir ?? '').toLowerCase();
  const m = section.match(/\b(in beiden Richtungen|Richtung [^,;]+?)(?= zwischen| in Höhe| ab | bis |,|$)/i);
  if (m) return m[1].replace(/^in beiden Richtungen$/i, 'both directions').replace(/^Richtung /i, 'towards ');
  if (d === 'beidseitig') return 'both directions';
  if (d === 'einseitig') return 'one direction';
  return null;
}

function geometry(g: any): { point: [number, number] | null; lines: number[][] } {
  let point: [number, number] | null = null;
  const lines: number[][] = [];
  const visit = (x: any) => {
    if (!x) return;
    if (x.type === 'GeometryCollection') return (x.geometries ?? []).forEach(visit);
    if (x.type === 'Point' && !point && Array.isArray(x.coordinates)) point = [+(+x.coordinates[0]).toFixed(6), +(+x.coordinates[1]).toFixed(6)];
    if (x.type === 'LineString') lines.push((x.coordinates as number[][]).flatMap(([lon, lat]) => [+lon.toFixed(6), +lat.toFixed(6)]));
    if (x.type === 'MultiLineString') for (const l of x.coordinates) lines.push((l as number[][]).flatMap(([lon, lat]) => [+lon.toFixed(6), +lat.toFixed(6)]));
  };
  visit(g);
  return { point, lines: lines.filter((l) => l.length >= 4) };
}

/** "Berlin, Badstraße in Höhe …" → "Badstraße" (the Landesmeldestelle puts the whole location into `street`). */
function streetName(street: string): string {
  const road = street.match(/^([AB]\s?\d+)\s+Berlin\b/)?.[1];
  const s = street.replace(/^(?:[AB]\s?\d+\s+)?Berlin(-[\wäöüß-]+)?,\s*/i, '').trim();
  if (road && s) return `${road} · ${streetName(s)}`;
  const m = s.match(/^(.+?)(?:\s+(?:zwischen|in Höhe|ab|bis|im Bereich|Höhe|vor|nach|Richtung|in beiden Richtungen)\b|,|$)/i);
  return (m?.[1] ?? s).trim() || s;
}

function normalizeFeature(f: any, src: 'viz' | 'tic'): RoadEvent | null {
  const p = f?.properties ?? {};
  const { point, lines } = geometry(f?.geometry);
  const anchor = point ?? (lines[0] ? [lines[0][0], lines[0][1]] as [number, number] : null);
  if (!anchor || !inBerlin(anchor[0], anchor[1])) return null;
  const section = cleanText(p.section) || null;
  const rawStreet = cleanText(p.street);
  const total = typeof p.total_lanes === 'number' ? p.total_lanes : null;
  const closed = typeof p.closed_lanes === 'number' ? p.closed_lanes : null;
  return {
    id: String(p.id ?? ''),
    kind: kindOf(p.subtype, p.icon),
    severity: severityOf(p.severity),
    street: streetName(src === 'tic' && /^B\d+ Berlin$/.test(rawStreet) && section ? section : rawStreet || section || 'Berlin'),
    section: section && section !== rawStreet ? section : src === 'tic' ? section : null,
    direction: directionOf(p.direction, `${section ?? ''} ${rawStreet} ${cleanText(p.content)}`),
    text: cleanText(p.content),
    from: parseVizTime(p.validity?.from),
    to: parseVizTime(p.validity?.to),
    lanes: total !== null && closed !== null ? [closed, total] : null,
    point,
    lines,
    updated: typeof p.tstore === 'string' ? p.tstore : null,
    src,
  };
}

/** Merge both files (curated items replace their Landesmeldestelle twin), keep only currently valid events. */
export function normalizeViz(tic: any, viz: any, nowMs = Date.now()): RoadData {
  const curated = (viz?.features ?? []).map((f: any) => ({ f, e: normalizeFeature(f, 'viz') })).filter((x: any) => x.e);
  const twins = new Set<string>(curated.map((x: any) => x.f.properties?.lms_id).filter(Boolean));
  const all: RoadEvent[] = curated.map((x: any) => x.e);
  for (const f of tic?.features ?? []) {
    if (twins.has(f?.properties?.id)) continue;
    const e = normalizeFeature(f, 'tic');
    if (e) all.push(e);
  }
  if (!all.length && !(tic?.features?.length || viz?.features?.length)) throw new Error('VIZ: both files are empty');
  const counts = { closure: 0, roadworks: 0, hazard: 0, disruption: 0, future: 0, expired: 0 };
  const events: RoadEvent[] = [];
  for (const e of all) {
    if (e.from && Date.parse(e.from) > nowMs) { counts.future++; continue; }
    if (e.to && Date.parse(e.to) < nowMs) { counts.expired++; continue; }
    counts[e.kind]++;
    events.push(e);
  }
  return { events, counts };
}

export const vizRoadworks: Connector<RoadData> = {
  id: 'viz-roadworks',
  intervalMs: 5 * 60_000,
  attribution: 'Roadworks & closures: Digitale Plattform Stadtverkehr Berlin / Baustellen, Sperrungen und sonstige Störungen von besonderem verkehrlichem Interesse, Verkehrsinformationszentrale Berlin (VIZ), dl-de/by-2.0',
  async fetch() {
    const [tic, viz] = await Promise.allSettled([getJson<any>(TIC, 30_000), getJson<any>(VIZ, 30_000)]);
    if (tic.status === 'rejected' && viz.status === 'rejected') throw tic.reason;
    return normalizeViz(tic.status === 'fulfilled' ? tic.value : null, viz.status === 'fulfilled' ? viz.value : null);
  },
};

export default vizRoadworks;
