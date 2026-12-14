// Living Berlin's guided tours and viewpoints (shared/tours.ts, the classic app's ui/tours.ts) as the engine's tours
// (live/tours.ts), which Living Boston baked into /city/tours/tours.json. Built in the browser from the curated stops and
// the Wikipedia texts the Worker serves (/api/feeds/wikipedia-tours, via adapters/landmarks-tours.ts): each stop's text
// is its article's lead paragraph, its picture the article's page image (loaded from Wikimedia, credited on the card).
import { TOURS, VIEWPOINTS, shortBlurb, type WikiKey } from '../../../../../shared/tours.ts';
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Tour, TourStop } from '../../live/tours.ts';
import type { TourWikiData, WikiPage } from './types.ts';

const DETOUR = 1.3, WALK = 80; // street detour over the straight line; metres a minute on foot (the classic app's walkMin)
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);
const way = (m: number) => `about ${Math.max(1, Math.round((m * DETOUR) / WALK))} min on foot (${m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`} as the crow flies)`;
const fileName = (u: string | null) => { if (!u) return 'Wikimedia Commons'; try { return 'Wikimedia Commons, ' + decodeURIComponent(u.split('File:')[1] ?? '').replace(/_/g, ' '); } catch { return 'Wikimedia Commons'; } };
/** A picture for a stop: the page image (address, description, credit) */
const pic = (p: WikiPage | null | undefined, name: string): TourStop['i'] => (p?.thumb ? [p.thumb.url, name, fileName(p.thumb.file)] : null);
const CREDIT = 'Wikipedia (CC BY-SA 4.0), pictures from Wikimedia Commons';

export function berlinTours(w: TourWikiData | null): Tour[] {
  const page = (k: WikiKey | null) => (k ? w?.pages[k] ?? null : null);
  const tours: Tour[] = TOURS.map((t) => {
    const stops = t.stops.map((s): TourStop => { const p = page(s.wiki); return { n: s.name, x: toX(s.lon), z: toZ(s.lat), t: shortBlurb(p?.extract, 520) || (p?.description ?? ''), u: p?.url ?? null, i: pic(p, s.name), a: null }; });
    stops.forEach((s, i) => { s.d = i + 1 < stops.length ? `${stops[i + 1].n}, ${way(dist(s, stops[i + 1]))}` : null; });
    const km = stops.slice(1).reduce((a, s, i) => a + dist(stops[i], s), 0);
    return { id: t.id, title: t.title, about: `${t.area}. ${stops.length} stops, ${(km / 1000).toFixed(1)} km.`, minutes: null, credit: CREDIT, stops };
  });
  // the viewpoints: high places to look at the city from, as one more tour
  const vp = VIEWPOINTS.map((v): TourStop => {
    const p = page(v.wiki), facts = [`Viewing height: ${v.height}.`, v.access, v.hours ? `Hours (indicative, OpenStreetMap): ${v.hours}.` : ''].filter(Boolean).join(' ');
    return { n: v.name, x: toX(v.lon), z: toZ(v.lat), t: [shortBlurb(p?.extract, 360) || v.about || '', facts].filter(Boolean).join('\n\n'), u: p?.url ?? null, i: pic(p, v.name), a: null, d: null };
  });
  tours.push({ id: 'viewpoints', title: 'Viewpoints over Berlin', about: 'Towers, roofs, a hill and a bridge to look at the city from.', minutes: null, credit: CREDIT, stops: vp });
  return tours;
}
