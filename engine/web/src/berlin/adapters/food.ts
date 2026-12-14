// Food & drink: restaurants, cafés, bars, Döner, bakeries, ice cream, Spätis and beer gardens from OpenStreetMap
// (our Worker's `osm-food` connector, server/src/feeds/city-food.ts: a daily snapshot with opening hours worked out as
// open intervals). ~16k places, so the layer is off by default and its glyphs appear only from street level
// (layer "food", far 0.75 m/px); open or closed is evaluated here once a minute, for the cards.
import type { Entity } from '../../../../shared/model.ts';
import { defineAdapter } from '../adapter.ts';
import { setCityData } from '../city/data.ts';
import { stateAt, statusText, todayText } from '../city/hours.ts';
import type { FoodData, FoodPlace } from '../city/types.ts';

const CATS: Record<string, string> = { restaurant: 'Restaurant', cafe: 'Café', bar: 'Bar or pub', doner: 'Döner', fast_food: 'Fast food', bakery: 'Bakery', ice_cream: 'Ice cream', spaeti: 'Späti', biergarten: 'Beer garden' };
let data: FoodData | null = null, stamp: number | null = null, lastMinute = -1;
/** status text per place id, to hand over only what changed each minute */
const said = new Map<string, string>();

function entity(p: FoodPlace, d: FoodData, now: number, t: number): Entity {
  const [lon, lat, c, name, oh, cuisine, osm] = p, iv = oh >= 0 ? d.hours.iv[oh] : null, s = oh >= 0 ? stateAt(iv, d.hours, now) : null, cat = d.categories[c] ?? '';
  const rows = [['Now', s ? statusText(s, now) : 'No opening hours in OpenStreetMap'], ['Today', s ? todayText(iv, d.hours, now) : null], ['Opening hours', oh >= 0 ? d.oh[oh] : null], ['Cuisine', cuisine || null], ['OpenStreetMap', osm]].filter(([, v]) => v).map(([name, value]) => ({ name, value }));
  return { id: 'food:' + osm, kind: 'place', source: 'food', label: name, lat, lon, t, basis: 'observed', props: { kick: CATS[cat] ?? 'Food & drink', food: { cat, open: s?.status === 'open' }, readings: rows } };
}

/** The "Now" line alone, cheap enough to work out for every place each minute. */
const nowText = (p: FoodPlace, d: FoodData, now: number) => (p[4] >= 0 ? statusText(stateAt(d.hours.iv[p[4]], d.hours, now), now) : '');
const stampOf = (d: FoodData, now: number) => d.fetchedAt || stamp || now;

export default defineAdapter<[FoodData]>({
  id: 'food',
  urls: ['/api/feeds/osm-food'],
  intervalMs: 30 * 60e3, // a daily snapshot; ~1.5 MB, so not often
  staleAfterMs: 3 * 86400e3,
  map([f], { now }) {
    if (!f?.data) return undefined;
    if (f.updated !== stamp || !data) { data = f.data; stamp = f.updated; setCityData('food', data); }
    const d = data, t = stampOf(d, now), list: Entity[] = []; said.clear();
    for (const p of d.places) if (p[3]) { list.push(entity(p, d, now, t)); said.set(p[6], nowText(p, d, now)); }
    lastMinute = Math.floor(now / 60e3);
    return { entities: list };
  },
  tick({ now }) {
    const m = Math.floor(now / 60e3); if (m === lastMinute || !data) return; lastMinute = m;
    const d = data, t = stampOf(d, now), ch: Entity[] = [];
    for (const p of d.places) { if (!p[3] || p[4] < 0) continue; const v = nowText(p, d, now); if (said.get(p[6]) !== v) { said.set(p[6], v); ch.push(entity(p, d, now, t)); } }
    return ch;
  },
  record: {
    name: 'Food & drink (OpenStreetMap)', provider: 'OpenStreetMap contributors (Overpass API), via the Living Berlin Worker', category: 'city', docs: 'https://wiki.openstreetmap.org/wiki/Key:amenity',
    license: 'ODbL 1.0 (© OpenStreetMap contributors)', dataType: 'Overpass JSON, opening_hours evaluated on the Worker', updateFrequency: 'daily snapshot; open or closed worked out in the browser every minute',
    limitations: 'Opening hours as mapped in OSM; places without a name are left out. Shown from street level only.',
  },
});
