// DEV ONLY: HUD preview with UI MOCKS. Nothing in this file is real data and none of it ships in web/src.
import { ScatterplotLayer } from '@deck.gl/layers';
import type { PickingInfo } from '@deck.gl/core';
import { createHarness } from './harness.ts';
import { mountHud } from '../src/ui/hud.ts';
import type { LayerController, LayerMeta, RadarTimeline, Selection, WeatherNow } from '../src/core/types.ts';

const q = new URLSearchParams(location.search);
const state = q.get('state') ?? '';

// ---------- UI MOCK: transit ----------
type Dot = { id: number; line: string; color: string; cx: number; cy: number; r: number; w: number; p: number };
const LINES: [string, string][] = [['U2', '#da421e'], ['U5', '#7e5330'], ['S7', '#816da6'], ['M10', '#be1414'], ['S41', '#ad5937'], ['100', '#a5027d'], ['U8', '#224f86']];
const dots: Dot[] = Array.from({ length: 260 }, (_, i) => {
  const [line, color] = LINES[i % LINES.length];
  return { id: i, line, color, cx: 13.405 + (Math.sin(i * 12.9) * 0.05), cy: 52.52 + (Math.cos(i * 7.3) * 0.03), r: 0.002 + (i % 9) * 0.0012, w: 0.05 + (i % 5) * 0.02, p: i };
});
const dotPos = (d: Dot, t: number): [number, number] => [d.cx + Math.cos(d.p + (t / 1000) * d.w) * d.r * 1.6, d.cy + Math.sin(d.p + (t / 1000) * d.w) * d.r];
const hex = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as [number, number, number];
let vehicles = 1024;
let onTime = 82;

const transit: LayerController = {
  id: 'transit', label: 'Public transport', visible: true,
  start() { setInterval(() => { vehicles += Math.round((Math.random() - 0.45) * 40); onTime = Math.min(99, Math.max(60, onTime + Math.round((Math.random() - 0.5) * 4))); }, 5000); },
  setVisible(v) { this.visible = v; },
  deckLayers(now) {
    return [new ScatterplotLayer<Dot>({
      id: 'mock-vehicles', data: dots, pickable: true, radiusUnits: 'pixels', getRadius: 5, stroked: true, getLineColor: [255, 255, 255, 200], lineWidthUnits: 'pixels', getLineWidth: 1.2,
      getPosition: (d) => dotPos(d, now), getFillColor: (d) => hex(d.color), updateTriggers: { getPosition: now },
    })];
  },
  meta(): LayerMeta {
    return {
      updated: Date.now() - 12_000, stale: false, summary: `${vehicles.toLocaleString('en-US')} vehicles · ${Math.round(vehicles * 0.95).toLocaleString('en-US')} with live delays`,
      stats: { 'Vehicles moving': vehicles, 'On time': `${onTime}%` },
      legend: [{ color: '#2a6ebb', label: 'U-Bahn', count: 182 }, { color: '#3e9c3a', label: 'S-Bahn', count: 141 }, { color: '#d6262a', label: 'Tram', count: 236 }, { color: '#8b3c94', label: 'Bus', count: 449 }, { color: '#1e9c9c', label: 'Ferry', count: 4 }, { color: '#a7a9ac', label: 'Regional', count: 12 }],
    };
  },
  select(info: PickingInfo): Selection | null {
    const d = info.object as Dot | undefined;
    return d ? mockSelection(d) : null;
  },
};

function mockSelection(d: Dot): Selection {
  return {
    kind: 'vehicle', key: `trip-${d.id}`, title: `${d.line} → S+U Pankow`, color: d.color,
    // Getters, like the real transit layer: values change while the card is open.
    get subtitle() { return `U-Bahn, ${Math.floor(Date.now() / 4000) % 4} min late`; },
    get fields(): [string, string][] { return [['Next stop', 'Alexanderplatz'], ['Arrives', `in ${60 - new Date().getSeconds()} s`], ['Previous stop', 'Klosterstraße'], ['Speed', `${30 + (new Date().getSeconds() % 9)} km/h`], ['Trip', `#${1200 + d.id}`]]; },
    position: () => dotPos(d, Date.now()),
  };
}

// ---------- UI MOCK: bikes ----------
const bikes: LayerController = {
  id: 'bikes', label: 'Bike share', visible: true,
  start() {}, setVisible(v) { this.visible = v; }, deckLayers: () => [],
  meta: () => state === 'stale'
    ? { updated: Date.now() - 7 * 60_000, stale: true, error: 'HTTP 503 from gbfs.nextbike.net', summary: '642 stations · 3,980 bikes', stats: { 'Bikes free': 3980 }, legend: [{ color: '#5fe0b3', label: 'Plenty' }, { color: '#f4c13f', label: 'A few' }, { color: '#ff6f6f', label: 'Empty' }] }
    : { updated: Date.now() - 41_000, stale: false, summary: '642 stations · 4,112 bikes', stats: { 'Bikes free': 4112 }, legend: [{ color: '#5fe0b3', label: 'Plenty', count: 388 }, { color: '#f4c13f', label: 'A few', count: 201 }, { color: '#ff6f6f', label: 'Empty', count: 53 }] },
};

// ---------- UI MOCK: radar ----------
const now5 = Math.floor(Date.now() / 300_000) * 300_000;
const frames = Array.from({ length: 25 }, (_, i) => ({ t: new Date(now5 + (i - 12) * 300_000), forecast: i > 12 }));
let fi = 12;
let playing = state !== 'paused';
const subs = new Set<() => void>();
const emit = () => subs.forEach((cb) => cb());
const radarTl: RadarTimeline = {
  frames: () => frames, frameIndex: () => fi, setFrame(i) { fi = i; emit(); },
  playing: () => playing, setPlaying(p) { playing = p; emit(); },
  onChange(cb) { subs.add(cb); return () => subs.delete(cb); },
};
setInterval(() => { if (playing) { fi = (fi + 1) % frames.length; emit(); } }, 700);
const radar: LayerController = {
  id: 'radar', label: 'Rain radar', visible: state !== 'noradar',
  start() {}, setVisible(v) { this.visible = v; }, deckLayers: () => [],
  meta: () => ({ updated: Date.now() - 140_000, stale: false, summary: 'Light rain over Spandau, moving east', stats: { Rain: 'Light rain' }, legend: [{ color: '#9fd0ff', label: 'Drizzle' }, { color: '#4d8dff', label: 'Rain' }, { color: '#f4c13f', label: 'Heavy' }, { color: '#ff6f6f', label: 'Storm' }] }),
};

// ---------- UI MOCK: weather ----------
const weather: WeatherNow = { t: new Date().toISOString(), temperature: 3.4, condition: 'dry', icon: state === 'night' ? 'partly-cloudy-night' : 'partly-cloudy-day', cloudCover: 62, windSpeed: 14, windDirection: 250, precipitation: 0, station: 'Berlin-Tempelhof' };

// ---------- UI MOCK: plug-in feeds (groups/colours as the feeds would declare them) ----------
type MockFeed = [id: string, label: string, group: LayerController['group'] | undefined, color: string | undefined, visible: boolean, summary: string, stats: Record<string, number | string>, legend?: LayerMeta['legend'], mode?: 'stale' | 'error' | 'waiting'];
const FEEDS: MockFeed[] = [
  ['atmosphere', 'Sky & weather', undefined, undefined, true, 'Overcast, 62% cloud, sunset 15:53', { Clouds: '62%' }],
  ['food', 'Food open now', 'City', '#ff9f6e', true, '1,284 places open, 212 closing within the hour', { 'Open now': 1284 }, [{ color: '#ff9f6e', label: 'Restaurant', count: 802 }, { color: '#f6e05e', label: 'Café', count: 311 }, { color: '#fc8181', label: 'Imbiss', count: 171 }]],
  ['markets', 'Christmas markets', 'City', '#f6c453', true, '64 markets, 58 open today', { 'Markets open': 58 }],
  ['landmarks', 'Landmarks', 'City', undefined, false, '120 sights with opening hours', { Sights: 120 }],
  ['roadworks', 'Roadworks', 'City', '#f6ad55', false, '412 sites, 37 with full closures', { Roadworks: 412 }, undefined, 'stale'],
  ['power', 'Power grid', 'City', '#ffd166', false, '', {}, undefined, 'waiting'],
  ['scooters', 'E-scooters', 'Move', '#9be15d', false, '11,930 scooters from 4 operators', { Scooters: 11930 }],
  ['aircraft', 'Aircraft', 'Sky', '#d6bcfa', true, '23 aircraft within 40 km, 4 landing at BER', { Aircraft: 23 }],
  ['iss', 'Space & ISS', 'Sky', undefined, false, 'ISS passes over Berlin at 17:42 tonight', { 'Next ISS pass': '17:42' }],
  ['warnings', 'Weather warnings', 'Sky', '#fc8181', true, 'No warnings for Berlin', { Warnings: 0 }],
  ['rivers', 'Rivers', 'Nature', '#4fd1c5', true, 'Spree at Mühlendamm 3.21 m, steady', { 'Spree level': '3.21 m' }],
  ['air', 'Air quality', 'Nature', '#68d391', false, 'Good: PM2.5 8 µg/m³ citywide', { 'Air quality': 'Good' }],
  ['trees', 'Street trees', 'Nature', undefined, false, '', {}, undefined, 'error'],
];
const feeds: LayerController[] = FEEDS.map(([id, label, group, color, visible, summary, stats, legend, mode]) => ({
  id, label, group, color, visible,
  start() {}, setVisible(v) { this.visible = v; }, deckLayers: () => [],
  meta: () => ({
    updated: mode === 'waiting' || mode === 'error' ? null : Date.now() - (mode === 'stale' ? 22 * 60_000 : 30_000 + (id.length * 9_000)),
    stale: mode === 'stale', error: mode === 'error' ? 'HTTP 502 from gdi.berlin.de' : null, summary, stats, legend,
  }),
}));

const controllers = [transit, bikes, radar, ...feeds];
const { map, overlay } = createHarness(controllers);
const hud = mountHud({
  map, controllers, radar: radarTl,
  weather: { get: () => weather, onChange: () => () => {} },
  theme: () => ({ mode: (state === 'night' ? 'night' : state === 'day' ? 'day' : 'dusk') }),
  credits: async () => [
    'Public transport data: © VBB Verkehrsverbund Berlin-Brandenburg GmbH (CC-BY 4.0)',
    'Weather and radar: © Deutscher Wetterdienst (DWD), via Bright Sky',
    'Bike share: nextbike Berlin (GBFS, CC0 1.0)',
    'Base map: © OpenStreetMap contributors, OpenFreeMap',
    'Concept: inspired by Living DC (asbadatala) and Living Boston (Philip Anderson)',
  ],
});
hud.onFollowChange((f) => console.log('[mock] following', f));
overlay.setProps({ onClick: (info: PickingInfo) => hud.showSelection(transit.select!(info)) });

// Simulated boot progress.
const steps: [number, string][] = [[0.15, 'Loading map style'], [0.4, 'Loading timetable'], [0.7, 'Placing vehicles'], [0.9, 'Fetching rain radar']];
steps.forEach(([p, l], i) => setTimeout(() => hud.setLoading(p, l), 300 + i * 500));
if (state !== 'loading') setTimeout(() => hud.hideLoading(), 2600);

if (state === 'card' || state === 'follow') setTimeout(() => {
  hud.showSelection(mockSelection(dots[3]));
  if (state === 'follow') (document.querySelector('.lb-card-foot .lb-btn') as HTMLButtonElement)?.click();
}, 3000);
if (state === 'credits') setTimeout(() => (document.querySelector('.lb-dock-foot .lb-textbtn') as HTMLButtonElement)?.click(), 3000);
if (state === 'keys') setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' })), 3000);
if (state === 'views') setTimeout(() => (document.querySelector('.lb-cbtn--views') as HTMLButtonElement)?.click(), 3000);
