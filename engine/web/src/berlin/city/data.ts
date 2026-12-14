// The raw city payloads the 3D city content needs beyond entities (the Wall's course, the sectors, the markets' hours,
// the tour texts). The adapters (adapters/{markets,wall,landmarks,food}*.ts) put each payload here as it arrives;
// BerlinCity (./index.ts) draws from it. Entities for cards and search still go through the Live store as usual.
import type { FoodData, MarketsData, TourWikiData, WallData } from './types.ts';

export interface CityData { markets: MarketsData | null; wall: WallData | null; food: FoodData | null; tours: TourWikiData | null }
export const cityData: CityData = { markets: null, wall: null, food: null, tours: null };
const subs: ((k: keyof CityData) => void)[] = [];

/** Keep a payload (same object again: nothing happens) and tell the renderer. */
export function setCityData<K extends keyof CityData>(k: K, v: CityData[K]) {
  if (cityData[k] === v || v == null) return;
  cityData[k] = v; for (const f of subs) f(k);
}
export const onCityData = (f: (k: keyof CityData) => void) => { subs.push(f); };
