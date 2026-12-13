// Food & drink, open now: restaurants, cafés, bars & pubs, Döner, fast food, bakeries, ice cream, Spätis and beer gardens
// from OpenStreetMap (one Overpass query per day, cached on disk; see _city.ts).
// Served at /api/feeds/osm-food. The connector ticks hourly but only re-queries Overpass when the snapshot is 24 h old;
// each tick it (re)evaluates the `opening_hours` tags into open intervals for today + 2 days (only when the Berlin date
// or the snapshot changed), so the browser can decide "open now" every minute without any library or upstream call.
import type { Connector } from '../core/connector.ts';
import { HOUR_MS, hoursWindow, osmIntervals, osmSnapshot, type OsmPoi, type OsmSnapshot } from './_city.ts';

export const FOOD_CATEGORIES = ['restaurant', 'cafe', 'bar', 'doner', 'fast_food', 'bakery', 'ice_cream', 'spaeti', 'biergarten'] as const;
export type FoodCategory = (typeof FOOD_CATEGORIES)[number];

export function foodCategory(t: Record<string, string>): FoodCategory | null {
  const kebab = /kebab|döner|doner|dürüm/i.test(t.cuisine ?? '');
  switch (t.amenity) {
    case 'restaurant': return kebab ? 'doner' : 'restaurant';
    case 'fast_food': return kebab ? 'doner' : 'fast_food';
    case 'cafe': return 'cafe';
    case 'bar': case 'pub': return 'bar';
    case 'ice_cream': return 'ice_cream';
    case 'biergarten': return 'biergarten';
  }
  if (t.shop === 'bakery') return 'bakery';
  if (t.shop === 'convenience' || t.shop === 'kiosk') return 'spaeti';
  return null;
}

const cleanCuisine = (c: string | undefined) => (c ? c.split(';').map((s) => s.trim().replace(/_/g, ' ')).filter(Boolean).slice(0, 3).join(', ') : '');

/** [lon, lat, category index, name, opening-hours index (-1 = none), cuisine, OSM id ("n123", "w45")] */
export type FoodPlace = [number, number, number, string, number, string, string];

export interface FoodData {
  osmBase: string | null; // OSM data timestamp of the snapshot
  fetchedAt: number; // when the snapshot was queried
  source: string; // Overpass host
  categories: readonly string[];
  places: FoodPlace[];
  oh: string[]; // unique opening_hours values
  hours: { base: number; until: number; day: string; iv: (number[] | null)[] }; // iv[i] for oh[i], null = unparseable
}

function normalise(food: OsmPoi[]): Pick<FoodData, 'places' | 'oh'> {
  const ohIdx = new Map<string, number>();
  const oh: string[] = [];
  const places: FoodPlace[] = [];
  for (const p of food) {
    const cat = foodCategory(p.tags);
    if (!cat) continue;
    const h = p.tags.opening_hours?.trim();
    let hi = -1;
    if (h) {
      hi = ohIdx.get(h) ?? -1;
      if (hi < 0) { hi = oh.length; oh.push(h); ohIdx.set(h, hi); }
    }
    places.push([+p.lon.toFixed(5), +p.lat.toFixed(5), FOOD_CATEGORIES.indexOf(cat), p.tags.name || p.tags.brand || '', hi, cleanCuisine(p.tags.cuisine), p.id]);
  }
  return { places, oh };
}

let last: { snap: OsmSnapshot; base: Pick<FoodData, 'places' | 'oh'>; data: FoodData } | null = null;

export async function fetchFood(): Promise<FoodData> {
  const snap = await osmSnapshot();
  const w = hoursWindow();
  if (last && last.snap === snap && last.data.hours.day === w.day) return last.data;
  const base = last?.snap === snap ? last.base : normalise(snap.food);
  const t0 = Date.now();
  const iv = osmIntervals(base.oh, w);
  console.log(`[osm-food] ${base.places.length} places, ${base.oh.length} distinct opening_hours evaluated in ${Date.now() - t0} ms`);
  const data: FoodData = { osmBase: snap.osmBase, fetchedAt: snap.fetchedAt, source: snap.source, categories: FOOD_CATEGORIES, ...base, hours: { ...w, iv } };
  last = { snap, base, data };
  return data;
}

const food: Connector<FoodData> = {
  id: 'osm-food',
  intervalMs: HOUR_MS,
  attribution: 'Food & drink, weekly markets: © OpenStreetMap contributors (ODbL), via Overpass API',
  fetch: fetchFood,
};

export default food;
