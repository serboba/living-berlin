// Viewpoints & sunset: the eight curated places to see the skyline from (shared/tours.ts VIEWPOINTS, the classic map's
// layers/feeds/viewpoints.ts) → engine entities (kind "place", layer "viewpoints"), with the sun in words on the card:
// "Sunset in 23 min", golden hour, and where on the horizon the sun goes down. Their Wikipedia lead and page image come
// from the Worker's `wikipedia-tours` feed (the same payload as the tours). The 3D beams, the sunset ray and the
// "Look from here" / "Face the sunset" bar are berlin/extras/viewpoints3d.ts.
import type { Entity } from '../../../../shared/model.ts';
import { VIEWPOINTS } from '../../../../../shared/tours.ts';
import { defineAdapter } from '../adapter.ts';
import type { TourWikiData } from '../city/types.ts';
import { compass16, nextSunset, sunStatus } from '../extras/sun.ts';
import { fTime } from '../../ui/dom.ts';

export default defineAdapter<[TourWikiData]>({
  id: 'viewpoints',
  urls: ['/api/feeds/wikipedia-tours'],
  // the texts change weekly; the poll is for the sun, which moves on
  intervalMs: 60e3,
  staleAfterMs: 8 * 86400e3,
  map([f], { now }) {
    const pages = f?.data?.pages ?? {};
    const entities = VIEWPOINTS.map((v): Entity => {
      const p = v.wiki ? pages[v.wiki] ?? null : null, s = sunStatus(now, v.lat, v.lon), set = nextSunset(now, v.lat, v.lon);
      const readings = [
        { name: 'Sun', value: [s.headline, s.detail].filter(Boolean).join('. ') },
        set ? { name: 'Sunset', value: `${fTime(set.t)}, toward the ${compass16(set.azimuth)} (${Math.round(set.azimuth)}°)` } : null,
        { name: 'Viewing height', value: v.height },
        { name: 'Access', value: v.access },
        v.hours ? { name: 'Hours', value: `${v.hours.replace(/-/g, '–').replace(/;\s*/g, '; ')} (indicative, OpenStreetMap)` } : null,
      ].filter(Boolean);
      return {
        id: 'viewpoints:' + v.id, kind: 'place', source: 'viewpoints', label: v.name, lat: v.lat, lon: v.lon, t: f?.updated ?? now, basis: 'observed',
        props: {
          kick: 'Viewpoint', readings, viewpoint: { id: v.id, eyeM: v.eyeM, look: v.look, phase: s.phase },
          ...(p || v.about ? { wiki: { id: 'vp-' + v.id, name: p?.title ?? v.name, text: p?.extract ?? v.about ?? null, about: p?.description ?? null, url: p?.url ?? null, picture: !!p?.thumb, src: p?.thumb?.url ?? null, by: p?.thumb ? 'Wikimedia Commons' : null, licence: null, page: p?.thumb?.file ?? null } } : {}),
        },
      };
    });
    return { entities };
  },
  record: {
    name: 'Viewpoints & sunset', provider: 'Curated viewpoints (shared/tours.ts); texts from Wikipedia via the Living Berlin Worker; sun from the browser\'s own ephemeris', category: 'city',
    docs: 'https://en.wikipedia.org/api/rest_v1/', license: 'Text: CC BY-SA 4.0 (Wikipedia); hours: ODbL (OpenStreetMap)', dataType: 'JSON',
    updateFrequency: 'sun times recomputed every minute; texts rebuilt weekly', limitations: 'Hours and access are indicative; check before you go.',
  },
});
