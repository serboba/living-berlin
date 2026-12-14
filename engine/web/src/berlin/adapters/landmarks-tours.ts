// Tour and viewpoint texts: the Wikipedia lead paragraph and page image of every stop of the guided tours and every
// viewpoint (shared/tours.ts), from our Worker's `wikipedia-tours` connector (server/src/feeds/tour-wiki.ts, text
// CC BY-SA 4.0, pictures from Wikimedia Commons). No entities: berlin/city/tours.ts turns the payload into the engine's
// tours (Places drawer → Tours), which Living Boston baked as /city/tours/tours.json.
import { defineAdapter } from '../adapter.ts';
import { setCityData } from '../city/data.ts';
import type { TourWikiData } from '../city/types.ts';

let stamp: number | null = null;

export default defineAdapter<[TourWikiData]>({
  id: 'tours',
  urls: ['/api/feeds/wikipedia-tours'],
  intervalMs: 6 * 3600e3,
  staleAfterMs: 8 * 86400e3,
  map([f]) {
    if (!f?.data) return undefined;
    if (f.updated !== stamp) { stamp = f.updated; setCityData('tours', f.data); }
    return {};
  },
  record: {
    name: 'Tours and viewpoints (Wikipedia)', provider: 'Wikipedia (REST page summaries) and Wikimedia Commons, via the Living Berlin Worker', category: 'city', docs: 'https://en.wikipedia.org/api/rest_v1/',
    license: 'Text: CC BY-SA 4.0 (Wikipedia); pictures: each file\'s own licence (Wikimedia Commons, linked from the stop)', dataType: 'JSON',
    updateFrequency: 'rebuilt weekly by the Worker', limitations: 'Stops and camera views are curated in shared/tours.ts; the texts are the articles\' lead paragraphs, unedited.',
  },
});
