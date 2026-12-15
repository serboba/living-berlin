import { CITY } from '../../../shared/city.ts';
import type { CityEvent, Entity, EntityKind, EventKind } from '../../../shared/model.ts';

/** What can be switched on and off. Anything not listed here still exists in search and the feed. */
export interface Layer { id: string; name: string; group: 'Moving' | 'Sky & water' | 'Streets' | 'City life' | 'History' | 'Nature' | 'Under the city' | 'World'; on: boolean; /** a baked overlay this layer shows, see overlays.ts */ overlay?: string; kinds?: EntityKind[]; events?: EventKind[]; icon: string; color: string; /** hide glyphs beyond this metres/pixel */ far: number; note?: string; sources?: RegExp; notSources?: RegExp }
// Living Berlin's layers: only what a Berlin feed or the bake fills (Living Boston's 311, harbor, groundwater, crashes,
// meetings, safety, wildlife, webcams, outages, venues and events had no Berlin source and are gone; docs/parity.md).
// Ids are kept from Living Boston where the HUD (berlin/hud/) and city.json text.layers refer to them.
export const LAYERS: Layer[] = [
  { id: 'rail', name: 'U-Bahn, S-Bahn & trams', group: 'Moving', on: true, kinds: ['subway', 'lightrail'], icon: 'train', color: '#c9574d', far: 99 },
  { id: 'commuter', name: 'Regional trains', group: 'Moving', on: true, kinds: ['commuter'], icon: 'train', color: '#80276C', far: 99 },
  { id: 'bus', name: 'Buses', group: 'Moving', on: true, kinds: ['bus'], icon: 'bus', color: '#e0a526', far: 99 },
  { id: 'air', name: 'Planes & helicopters', group: 'Moving', on: true, kinds: ['aircraft', 'helicopter'], icon: 'plane', color: '#7d9db5', far: 99 },
  { id: 'sea', name: 'Ferries & boats', group: 'Moving', on: true, kinds: ['ferry', 'vessel'], icon: 'boat', color: '#2f86a6', far: 99 },
  { id: 'traffic', name: 'Street traffic', group: 'Moving', on: true, icon: 'car', color: '#8d8a86', far: 99, note: 'simulated' },
  { id: 'stations', name: 'Stations & stops', group: 'Moving', on: true, kinds: ['station'], icon: 'T', color: '#3a3f45', far: 5.5 },
  { id: 'buoys', name: 'River & canal levels', group: 'Sky & water', on: true, kinds: ['gauge'], icon: 'wave', color: '#3f8fa8', far: 14 },
  { id: 'sky', name: 'ISS & satellite passes', group: 'Sky & water', on: true, events: ['satellite-pass', 'astronomy', 'launch'], icon: 'star', color: '#8f86c9', far: 99 },
  { id: 'weatheralerts', name: 'DWD weather warnings', group: 'Sky & water', on: true, events: ['weather-alert', 'flood', 'lightning', 'emergency-alert'], icon: 'alert', color: '#c9574d', far: 99 },
  { id: 'clouds', name: 'Clouds (DWD ICON)', group: 'Sky & water', on: true, icon: 'cloud', color: '#9aa7b3', far: 99 },
  { id: 'radar', name: 'Rain radar (DWD)', group: 'Sky & water', on: false, icon: 'cloud', color: '#5b93c9', far: 99 },
  { id: 'roads', name: 'Road closures & hazards', group: 'Streets', on: true, events: ['traffic', 'road-closure'], icon: 'cone', color: '#d9772b', far: 6 },
  { id: 'speed', name: 'Live traffic (VIZ Berlin)', group: 'Streets', on: true, kinds: ['roadsegment'], icon: 'car', color: '#9a9a4d', far: 99 },
  { id: 'construction', name: 'Roadworks', group: 'Streets', on: false, events: ['construction', 'public-works'], icon: 'cone', color: '#c9a23f', far: 3.2 },
  { id: 'bikes', name: 'Bike & scooter sharing', group: 'Streets', on: false, kinds: ['bikeshare'], icon: 'bike', color: '#2f7fc1', far: 1.4 },
  // drawn by berlin/extras/zones3d.ts (Dott's GBFS geofences), close up only
  { id: 'ev', name: 'EV charging', group: 'Streets', on: true, kinds: ['place'], icon: 'bolt', color: '#2fbf71', far: 2.6, sources: /^charging$/, note: 'close up' },
  { id: 'zones', name: 'E-scooter no-parking zones', group: 'Streets', on: false, icon: 'alert', color: '#d0505a', far: 3, note: 'close up' },
  // Living Berlin's city content (berlin/adapters/{markets,landmarks,wall,food,viewpoints}*.ts, drawn in 3D by berlin/city/ and berlin/extras/): entities of kind "place", told apart by source
  { id: 'markets', name: 'Christmas & weekly markets', group: 'City life', on: true, kinds: ['place'], icon: 'star', color: '#e2a93b', far: 3, sources: /^markets$/ },
  { id: 'landmarks', name: 'Landmarks', group: 'City life', on: true, kinds: ['place'], icon: 'venue', color: '#a9825a', far: 3.2, sources: /^landmarks$/ },
  { id: 'museums', name: 'Museums', group: 'City life', on: true, kinds: ['place'], icon: 'book', color: '#6f7fc4', far: 3.4, sources: /^museums$/ },
  { id: 'viewpoints', name: 'Viewpoints & sunset', group: 'City life', on: true, kinds: ['place'], icon: 'star', color: '#ffb266', far: 16, sources: /^viewpoints$/ },
  { id: 'food', name: 'Food & drink (close up)', group: 'City life', on: false, kinds: ['place'], icon: 'dot', color: '#e08a3c', far: 0.75, sources: /^food$/ },
  { id: 'wall', name: 'Berlin Wall, where it stood', group: 'History', on: true, kinds: ['place'], icon: 'flag', color: '#d6408f', far: 3, sources: /^wall$/ },
  { id: 'wallpieces', name: 'Berlin Wall, what survives', group: 'History', on: true, kinds: ['place'], icon: 'flag', color: '#8d8c86', far: 12, sources: /^wallpieces$/ },
  { id: 'divided', name: 'Divided Berlin, 1945–1990', group: 'History', on: false, kinds: ['place'], icon: 'flag', color: '#5f8fd6', far: 40, sources: /^divided$/ },
  { id: 'air-sensors', name: 'Air quality (BLUME)', group: 'Nature', on: false, kinds: ['sensor'], events: ['air-quality', 'water-quality'], icon: 'sensor', color: '#5f9a9a', far: 24 },
];
// a city may call a layer by its own name: city.json text.layers, by layer id
for (const l of LAYERS) { const n = CITY.text?.layers?.[l.id]; if (n) l.name = n; }
const eMap = new Map<string, Layer[]>(), vMap = new Map<string, Layer[]>();
for (const l of LAYERS) { for (const k of l.kinds ?? []) eMap.set(k, [...(eMap.get(k) ?? []), l]); for (const k of l.events ?? []) vMap.set(k, [...(vMap.get(k) ?? []), l]); }
const choose = (ls: Layer[] | undefined, src: string) => ls?.find((l) => (!l.sources || l.sources.test(src)) && (!l.notSources || !l.notSources.test(src)));
export const layerOfEntity = (e: Entity) => choose(eMap.get(e.kind), e.source);
export const layerOfEvent = (e: CityEvent) => choose(vMap.get(e.kind), e.source);
const KEY = 'lb.layers';
// once: bikes/scooters and the no-parking zones became off by default, so drop the old saved "on" for them
try { if (!localStorage.getItem('lb.layers.off1')) { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); delete s.bikes; delete s.zones; localStorage.setItem(KEY, JSON.stringify(s)); localStorage.setItem('lb.layers.off1', '1'); } } catch { /* private mode */ }
try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); for (const l of LAYERS) if (l.id in s) l.on = !!s[l.id]; } catch { /* private mode */ }
export const layer = (id: string) => LAYERS.find((l) => l.id === id)!;
/** A layer that arrives after start (a baked overlay): placed before the last group, with the choice the visitor saved for it. */
export function addLayer(l: Layer) { if (LAYERS.some((x) => x.id === l.id)) return; try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}'); if (l.id in s) l.on = !!s[l.id]; } catch { /* private mode */ } const i = LAYERS.findIndex((x) => x.group === 'World'); LAYERS.splice(i < 0 ? LAYERS.length : i, 0, l); }
export const saveLayers = () => { try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(LAYERS.map((l) => [l.id, l.on])))); } catch { /* ignore */ } };
