import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer } from '@deck.gl/layers';
import type { PickingInfo } from '@deck.gl/core';
import './style.css';
import { BERLIN } from '../../shared/geo.ts';
import { MODE_COLORS, type Mode, type VehicleRow } from '../../shared/transit.ts';

// ---------- map ----------
// MapLibre is pinned to v5: deck.gl's MapboxOverlay reads transform internals that v6 changed.
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [BERLIN.center.lon, BERLIN.center.lat],
  zoom: 13.5,
  pitch: 60,
  bearing: -17,
  maxPitch: 75,
  maxBounds: [[12.7, 52.15], [14.15, 52.85]],
  attributionControl: { compact: true },
  hash: true,
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

// OSM building extrusions from zoom 13 (the style starts them at 14), with a default height where OSM has none.
map.on('style.load', () => {
  if (map.getLayer('building')) map.setLayoutProperty('building', 'visibility', 'none');
  if (map.getLayer('building-3d')) {
    map.setLayerZoomRange('building-3d', 13, 24);
    map.setPaintProperty('building-3d', 'fill-extrusion-height', ['coalesce', ['get', 'render_height'], 10]);
    map.setPaintProperty('building-3d', 'fill-extrusion-base', ['coalesce', ['get', 'render_min_height'], 0]);
    map.setPaintProperty('building-3d', 'fill-extrusion-color', ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 10], 0, '#e3ddd3', 60, '#cfd6e0', 150, '#b9c7da']);
    map.setPaintProperty('building-3d', 'fill-extrusion-opacity', 0.9);
  }
});

const overlay = new MapboxOverlay({ interleaved: true, layers: [], getTooltip: tooltip });
map.addControl(overlay as unknown as maplibregl.IControl);

// ---------- state ----------
type LayerId = 'transit' | 'bikes' | 'radar';
const visible: Record<LayerId, boolean> = { transit: true, bikes: true, radar: true };

interface Route { name: string; mode: Mode; color: string }
let routes: Route[] = [];
let routesVersion: string | null = null;
let snap: { t0: number; t1: number; vehicles: VehicleRow[]; clockOffset: number } | null = null;

type Station = [number, number, number, number, number, string];
let bikes: { stations: Station[]; free: [number, number][] } | null = null;

const meta: Record<LayerId, { updated: number | null; stale: boolean; note: string; error?: string | null }> = {
  transit: { updated: null, stale: true, note: 'loading…' },
  bikes: { updated: null, stale: true, note: 'loading…' },
  radar: { updated: null, stale: true, note: 'loading…' },
};

const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const MODE_RGB = Object.fromEntries(Object.entries(MODE_COLORS).map(([k, v]) => [k, hex(v)])) as Record<Mode, [number, number, number]>;
const MODE_LABEL: Record<Mode, string> = { ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram', bus: 'Bus', ferry: 'Ferry', rail: 'Regional train' };

// ---------- data fetching ----------
async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

async function pollVehicles() {
  try {
    const d = await getJSON<any>('/api/transit/vehicles');
    if (d.version && d.version !== routesVersion) {
      const r = await getJSON<{ version: string; routes: Route[] }>('/api/transit/routes');
      routes = r.routes;
      routesVersion = r.version;
    }
    if (d.t0) {
      snap = { t0: d.t0, t1: d.t1, vehicles: d.vehicles, clockOffset: d.t0 - Date.now() / 1000 };
      const c = d.counts as Record<string, number>;
      meta.transit = {
        updated: d.realtime.updated,
        stale: d.realtime.stale,
        error: d.realtime.error,
        note: `${d.vehicles.length} vehicles · ${d.withRealtime} with live delays`,
      };
      transitCounts = c;
    } else {
      meta.transit = { updated: null, stale: true, note: d.status === 'building' ? 'building timetable index…' : `timetable ${d.status}` };
    }
  } catch (e) {
    meta.transit.stale = true;
    meta.transit.error = String(e);
  }
  renderPanel();
}
let transitCounts: Record<string, number> = {};

async function pollBikes() {
  try {
    const d = await getJSON<any>('/api/bikes');
    if (d.data) {
      bikes = d.data;
      const t = d.data.totals;
      meta.bikes = { updated: d.updated, stale: d.stale, error: d.error, note: `${t.stations} stations · ${t.bikesAtStations + t.freeBikes} bikes` };
    } else meta.bikes = { updated: null, stale: true, note: d.error ?? 'no data' };
  } catch (e) {
    meta.bikes.stale = true;
    meta.bikes.error = String(e);
  }
  renderPanel();
  renderLayers();
}

// ---------- radar ----------
interface RadarData { corners: [number, number][]; width: number; height: number; frames: { t: string; forecast: boolean; data: string }[] }
let radar: { frames: { t: Date; forecast: boolean; url: string }[]; corners: [number, number][] } | null = null;
let radarFrame = 0;
let radarPlaying = true;

// precipitation in 0.01 mm per 5 min → colour. 1 unit = 0.12 mm/h.
function radarColor(v: number): [number, number, number, number] {
  if (v < 1) return [0, 0, 0, 0];
  const stops: [number, [number, number, number, number]][] = [
    [1, [120, 170, 255, 110]], [5, [77, 171, 247, 160]], [15, [64, 192, 87, 185]], [40, [250, 176, 5, 205]], [80, [240, 62, 62, 220]], [150, [174, 62, 201, 230]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const f = (v - a) / (b - a);
      return ca.map((x, k) => Math.round(x + f * (cb[k] - x))) as [number, number, number, number];
    }
  }
  return stops[stops.length - 1][1];
}

function frameToDataUrl(b64: string, w: number, h: number): string {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < bytes.length; i++) img.data.set(radarColor(bytes[i]), i * 4);
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

async function pollRadar() {
  try {
    const d = await getJSON<{ updated: number | null; stale: boolean; error: string | null; data: RadarData | null }>('/api/radar');
    if (d.data) {
      const { width, height, corners } = d.data;
      radar = { corners, frames: d.data.frames.map((f) => ({ t: new Date(f.t), forecast: f.forecast, url: frameToDataUrl(f.data, width, height) })) };
      // start the loop at the latest observed frame
      const lastObserved = radar.frames.findLastIndex((f) => !f.forecast);
      radarFrame = Math.max(0, lastObserved);
      const slider = document.getElementById('radar-slider') as HTMLInputElement;
      slider.max = String(radar.frames.length - 1);
      const max = Math.max(...d.data.frames.map((f) => Math.max(...Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)))));
      meta.radar = { updated: d.updated, stale: d.stale, error: d.error, note: `${radar.frames.length} frames · ${max > 0 ? `peak ${(max * 0.12).toFixed(1)} mm/h` : 'no rain'}` };
      showRadarFrame();
    } else meta.radar = { updated: null, stale: true, note: d.error ?? 'no data' };
  } catch (e) {
    meta.radar.stale = true;
    meta.radar.error = String(e);
  }
  renderPanel();
}

function showRadarFrame() {
  if (!radar || !map.isStyleLoaded()) return;
  const f = radar.frames[radarFrame];
  const src = map.getSource('radar') as maplibregl.ImageSource | undefined;
  const coordinates = radar.corners as [[number, number], [number, number], [number, number], [number, number]];
  if (!src) {
    map.addSource('radar', { type: 'image', url: f.url, coordinates });
    const firstSymbol = map.getStyle().layers.find((l: { type: string }) => l.type === 'symbol')?.id;
    map.addLayer({ id: 'radar', type: 'raster', source: 'radar', paint: { 'raster-opacity': 0.75, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, firstSymbol);
  } else {
    src.updateImage({ url: f.url, coordinates });
  }
  map.setLayoutProperty('radar', 'visibility', visible.radar ? 'visible' : 'none');
  const label = document.getElementById('radar-label')!;
  label.textContent = `${f.t.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' })}${f.forecast ? ' (forecast)' : ''}`;
  (document.getElementById('radar-slider') as HTMLInputElement).value = String(radarFrame);
  document.getElementById('radar-time')!.hidden = !visible.radar;
}

setInterval(() => {
  if (!radar || !radarPlaying || !visible.radar) return;
  radarFrame = (radarFrame + 1) % radar.frames.length;
  showRadarFrame();
}, 700);

document.getElementById('radar-slider')!.addEventListener('input', (e) => {
  radarFrame = +(e.target as HTMLInputElement).value;
  radarPlaying = false;
  document.getElementById('radar-play')!.textContent = 'Play';
  showRadarFrame();
});
document.getElementById('radar-play')!.addEventListener('click', (e) => {
  radarPlaying = !radarPlaying;
  (e.target as HTMLButtonElement).textContent = radarPlaying ? 'Pause' : 'Play';
});

// ---------- deck.gl layers ----------
function vehiclePositions(): { lon: number; lat: number; v: VehicleRow }[] {
  if (!snap) return [];
  const now = Date.now() / 1000 + snap.clockOffset;
  const f = Math.min(1.6, Math.max(0, (now - snap.t0) / (snap.t1 - snap.t0)));
  return snap.vehicles.map((v) => ({ lon: v[1] + f * (v[3] - v[1]), lat: v[2] + f * (v[4] - v[2]), v }));
}

function bikeColor(s: Station): [number, number, number, number] {
  const bikes = s[2];
  if (bikes === 0) return [240, 62, 62, 230];
  if (bikes <= 2) return [253, 126, 20, 230];
  return [55, 178, 77, 230];
}

function renderLayers() {
  const layers = [];
  if (visible.bikes && bikes) {
    layers.push(
      new ScatterplotLayer<[number, number]>({
        id: 'free-bikes', data: bikes.free, getPosition: (d) => d, getRadius: 3, radiusMinPixels: 1.2, radiusMaxPixels: 3,
        getFillColor: [55, 178, 77, 150], pickable: false,
      }),
      new ScatterplotLayer<Station>({
        id: 'bike-stations', data: bikes.stations, getPosition: (d) => [d[0], d[1]], getRadius: 7, radiusMinPixels: 2, radiusMaxPixels: 7,
        getFillColor: bikeColor, stroked: true, getLineColor: [30, 30, 30, 160], lineWidthMinPixels: 0.5, pickable: true,
      }),
    );
  }
  if (visible.transit && snap) {
    layers.push(
      new ScatterplotLayer<{ lon: number; lat: number; v: VehicleRow }>({
        id: 'vehicles', data: vehiclePositions(),
        getPosition: (d) => [d.lon, d.lat, 6],
        getRadius: (d) => (routes[d.v[0]]?.mode === 'bus' ? 14 : 20),
        radiusMinPixels: 4, radiusMaxPixels: 16,
        getFillColor: (d) => MODE_RGB[routes[d.v[0]]?.mode ?? 'bus'],
        stroked: true, getLineColor: [255, 255, 255, 230], lineWidthMinPixels: 1,
        pickable: true,
        // Draw vehicles over buildings so they stay visible at high pitch.
        parameters: { depthCompare: 'always' },
      }),
    );
  }
  overlay.setProps({ layers });
}

function tooltip(info: PickingInfo): { html: string } | null {
  const o = info.object as any;
  if (!o) return null;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  if (info.layer?.id === 'vehicles') {
    const r = routes[o.v[0]];
    const delay = o.v[6] as number | null;
    const dtxt = delay === null ? 'timetable only' : Math.abs(delay) < 60 ? 'on time' : `${delay > 0 ? '+' : '−'}${Math.round(Math.abs(delay) / 60)} min`;
    return { html: `<b>${esc(MODE_LABEL[r?.mode ?? 'bus'])} ${esc(r?.name ?? '')}</b><br>${dtxt}` };
  }
  if (info.layer?.id === 'bike-stations') {
    const s = o as Station;
    return { html: `<b>${esc(s[5])}</b><br>${s[2]} bikes · ${s[3]} free docks` };
  }
  return null;
}

// ---------- panel ----------
function ago(ms: number | null): string {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

const LAYER_INFO: Record<LayerId, string> = { transit: 'Public transport', bikes: 'Bike share (nextbike)', radar: 'Rain radar (DWD)' };

const rows = {} as Record<LayerId, { badge: HTMLElement; info: HTMLElement; legend?: HTMLElement }>;

function buildPanel() {
  const el = document.getElementById('layers')!;
  for (const id of Object.keys(LAYER_INFO) as LayerId[]) {
    const row = document.createElement('label');
    row.className = 'layer';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = visible[id];
    cb.addEventListener('change', () => {
      visible[id] = cb.checked;
      if (id === 'radar') showRadarFrame();
      renderLayers();
    });
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = LAYER_INFO[id];
    const badge = document.createElement('span');
    const info = document.createElement('span');
    info.className = 'meta';
    row.append(cb, name, badge, info);
    rows[id] = { badge, info };
    if (id !== 'radar') {
      const lg = document.createElement('div');
      lg.className = 'legend';
      row.append(lg);
      rows[id].legend = lg;
    }
    el.append(row);
  }
  const lg = rows.bikes.legend!;
  for (const [c, t] of [['#37b24d', '3+ bikes'], ['#fd7e14', '1–2'], ['#f03e3e', 'empty']]) {
    const s = document.createElement('span');
    const dot = document.createElement('i');
    dot.style.background = c;
    s.append(dot, t);
    lg.append(s);
  }
}

function renderPanel() {
  for (const id of Object.keys(LAYER_INFO) as LayerId[]) {
    const m = meta[id];
    const { badge, info } = rows[id];
    badge.className = 'badge' + (m.updated ? (m.stale ? ' stale' : '') : ' wait');
    badge.textContent = m.updated ? (m.stale ? 'stale' : 'live') : '…';
    badge.title = m.error ? `Last error: ${m.error}` : '';
    info.textContent = `${m.note} · updated ${ago(m.updated)}`;
  }
  const lg = rows.transit.legend!;
  lg.textContent = '';
  for (const mode of ['ubahn', 'sbahn', 'tram', 'bus', 'rail', 'ferry'] as Mode[]) {
    if (!transitCounts[mode]) continue;
    const s = document.createElement('span');
    const dot = document.createElement('i');
    dot.style.background = MODE_COLORS[mode];
    s.append(dot, `${MODE_LABEL[mode]} ${transitCounts[mode]}`);
    lg.append(s);
  }
}

async function loadCredits() {
  try {
    const s = await getJSON<{ credits: string[] }>('/api/status');
    const ul = document.getElementById('credit-list')!;
    ul.innerHTML = '';
    for (const c of s.credits) {
      const li = document.createElement('li');
      li.textContent = c;
      ul.append(li);
    }
  } catch { /* retried below */ }
}

function tickClock() {
  document.getElementById('clock')!.textContent = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Europe/Berlin' });
}

// ---------- loops ----------
let lastFrame = 0;
function animate(t: number) {
  if (t - lastFrame > 33) { // ~30 fps is plenty for vehicles moving a few metres per second
    lastFrame = t;
    if (visible.transit && snap) renderLayers();
  }
  requestAnimationFrame(animate);
}

map.on('load', () => {
  showRadarFrame();
  renderLayers();
});

buildPanel();
renderPanel();
loadCredits();
pollVehicles();
pollBikes();
pollRadar();
setInterval(pollVehicles, 5_000);
setInterval(pollBikes, 60_000);
setInterval(pollRadar, 5 * 60_000);
setInterval(loadCredits, 10 * 60_000);
setInterval(() => { tickClock(); renderPanel(); }, 1000);
tickClock();
requestAnimationFrame(animate);
