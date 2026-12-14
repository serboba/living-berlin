// Roadworks, closures and hazards from VIZ Berlin (server/src/feeds/viz-roadworks.ts) → events: closures as
// `road-closure` and hazards as `traffic` (layer "Closures & incidents", on), roadworks as `construction` (layer
// "Street work & construction", off by default). Each carries its point and the first stretch of road as `path`,
// which the engine draws along the street.
import type { CityEvent } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';

/** Mirrors `RoadEvent` / `RoadData` in server/src/feeds/viz-roadworks.ts. */
interface RoadEvent {
  id: string; kind: 'closure' | 'roadworks' | 'hazard' | 'disruption'; severity: 'full' | 'direction' | 'partial' | null;
  street: string; section: string | null; direction: string | null; text: string; from: string | null; to: string | null;
  lanes: [number, number] | null; point: [number, number] | null; lines: number[][]; updated: string | null; src: 'viz' | 'tic';
}
interface RoadData { events: RoadEvent[] }

const KIND = { closure: 'road-closure', roadworks: 'construction', hazard: 'traffic', disruption: 'traffic' } as const;
const WHAT: Record<string, string> = { full: 'Closed', direction: 'Closed in one direction', partial: 'Lanes reduced' };
const time = (s: string | null) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : undefined; };

/** The longest line as [[lat, lon], ...] (the engine's path format). */
function pathOf(lines: number[][]): [number, number][] | undefined {
  const l = lines.reduce<number[] | null>((b, x) => (!b || x.length > b.length ? x : b), null);
  if (!l || l.length < 4) return undefined;
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < l.length; i += 2) out.push([l[i + 1], l[i]]);
  return out;
}

export default defineAdapter<[RoadData]>({
  id: 'roadworks',
  urls: ['/api/feeds/viz-roadworks'],
  intervalMs: 5 * 60e3,
  staleAfterMs: 60 * 60e3,
  map([f], { now }) {
    if (!f?.data) return f ? { events: [] } : undefined;
    const events = f.data.events.flatMap((r): CityEvent[] => {
      if (!r.point) return [];
      const start = time(r.from), end = time(r.to), upd = time(r.updated);
      if (end && end < now) return [];
      const what = r.severity ? WHAT[r.severity] : r.kind === 'closure' ? 'Closed' : r.kind === 'roadworks' ? 'Roadworks' : 'Hazard';
      const street = r.street.replace(/\s*\([^)]*\)\s*$/, '');
      return [{
        id: `roadworks:${r.src}:${r.id}`, kind: KIND[r.kind] ?? 'traffic', source: 'roadworks', basis: 'observed',
        title: `${what}: ${street}`, detail: [r.section, r.text].filter(Boolean).join('. '),
        lat: r.point[1], lon: r.point[0], place: r.street,
        // when the message was last edited, else its start: a closure that began years ago is not news
        t: Math.min(now, upd ?? start ?? f.updated ?? now), start, end,
        severity: r.kind === 'closure' || r.kind === 'hazard' ? 1 : 0,
        props: { ...(pathOf(r.lines) ? { path: pathOf(r.lines) } : {}), ...(r.direction ? { direction: r.direction } : {}), ...(r.lanes ? { lanes: `${r.lanes[0]} of ${r.lanes[1]} closed` } : {}), reported: r.src === 'viz' ? 'VIZ traffic desk' : 'Landesmeldestelle' },
      }];
    });
    return { events };
  },
  record: {
    name: 'Roadworks and closures (VIZ Berlin)', provider: 'Verkehrsinformationszentrale Berlin (VIZ), Digitale Plattform Stadtverkehr Berlin, via the Living Berlin Worker', category: 'streets',
    docs: 'https://daten.berlin.de/datensaetze/baustellen-sperrungen-und-sonstige-storungen-von-besonderem-verkehrlichem-interesse', license: 'dl-de/by-2.0: "Digitale Plattform Stadtverkehr Berlin / Baustellen, Sperrungen und sonstige Störungen von besonderem verkehrlichem Interesse"', dataType: 'GeoJSON',
    updateFrequency: 'Worker polls every 5 min', limitations: 'Only works the city lists as of special traffic interest. Expired items are left out.',
  },
});
