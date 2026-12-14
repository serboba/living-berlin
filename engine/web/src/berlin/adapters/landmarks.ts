// Landmarks with photos: ~180 notable places from Wikidata (CC0), each with the lead paragraph of its Wikipedia article
// (CC BY-SA 4.0) and its main picture from Wikimedia Commons (licence and author per file), from our Worker's
// `wikidata-landmarks` connector (server/src/feeds/city-landmarks.ts). Two adapters on the one feed, so museums are a
// layer of their own (book glyph) and every other landmark another. The card's "From Wikipedia" box (ui/app.ts wiki())
// is fed from `props.wiki` instead of Living Boston's /city/wiki relay, which our Worker does not have.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter, type FeedAdapter } from '../adapter.ts';
import { wikiCard, type Landmark, type LandmarkKind, type LandmarksData } from '../city/types.ts';

const KIND: Record<LandmarkKind, string> = { museum: 'Museum', church: 'Church', memorial: 'Memorial', park: 'Park', square: 'Square or street', venue: 'Venue', bridge: 'Bridge', building: 'Landmark' };

const entity = (l: Landmark, source: string, t: number): Entity => ({
  id: `${source}:${l.id}`, kind: 'place', source, label: l.name, lat: l.lat, lon: l.lon, t, basis: 'observed',
  props: {
    kick: KIND[l.kind] ?? 'Landmark',
    readings: l.description ? [{ name: 'What', value: l.description.replace(/^./, (c) => c.toUpperCase()) }] : [],
    wiki: wikiCard(l.id, l.name, l.extract, l.wiki, l.photo),
    // ranks the label and the glyph: the number of Wikipedia language editions
    rank: { sitelinks: l.sitelinks },
    ...(l.website ? { url: l.website } : {}),
  },
});

const record = (name: string): FeedAdapter['record'] => ({
  name, provider: 'Wikidata, Wikipedia and Wikimedia Commons, via the Living Berlin Worker', category: 'city', docs: 'https://www.wikidata.org/',
  license: 'Places: CC0 1.0 (Wikidata); text: CC BY-SA 4.0 (Wikipedia); photos: each file\'s own free licence and author, credited on the card (Wikimedia Commons)',
  dataType: 'JSON (SPARQL + Wikipedia REST summaries + Commons image info)', updateFrequency: 'rebuilt weekly by the Worker',
  limitations: 'Places with at least 12 Wikipedia language editions inside the city; photos only where the main image is freely licensed.',
});

const make = (id: string, name: string, want: (l: Landmark) => boolean) => defineAdapter<[LandmarksData]>({
  id, urls: ['/api/feeds/wikidata-landmarks'], intervalMs: 60 * 60e3, staleAfterMs: 8 * 86400e3,
  map([f]) { if (!f?.data) return undefined; const t = f.data.builtAt || f.updated || Date.now(); return { entities: f.data.landmarks.filter(want).map((l) => entity(l, id, t)) }; },
  record: record(name),
});

export default [
  make('landmarks', 'Landmarks (Wikidata, Wikipedia, Commons)', (l) => l.kind !== 'museum'),
  make('museums', 'Museums (Wikidata, Wikipedia, Commons)', (l) => l.kind === 'museum'),
];
