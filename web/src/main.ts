// Living Berlin: app shell. Wires the map style (sun + weather lighting), the live data layers, the weather
// atmosphere and the HUD together. Each piece lives in its own module; this file only connects them.
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { PickingInfo } from '@deck.gl/core';
// MapLibre is pinned to v5: deck.gl's MapboxOverlay reads transform internals that v6 changed.
import { BERLIN } from '../../shared/geo.ts';
import { getJSON, type LayerController, type Selection } from './core/types.ts';
import { buildStyle, applyTimeOfDay, themeFor } from './map/style.ts';
import { createTransitLayer } from './layers/transit.ts';
import { createBikesLayer } from './layers/bikes.ts';
import { createRadarLayer } from './layers/radar.ts';
import { createWeather } from './layers/weather.ts';
import { createAtmosphere } from './layers/atmosphere.ts';
import { mountHud } from './ui/hud.ts';
import { focus, focusView, type FocusId } from './core/focus.ts';
import { applyFocus } from './map/focus.ts';
import { attachFarBuildings } from './map/far-buildings.ts';
import { parseCameraHash, syncCameraHash } from './ui/permalink.ts';
import { ambientActive } from './ui/ambient.ts';
import { adaptPixelRatio, initialPixelRatio } from './map/quality.ts';
import { layerPrefs } from './core/layer-prefs.ts';
import { budgetHoverPicking } from './map/hover.ts';

const transit = createTransitLayer();
const bikes = createBikesLayer();
const radar = createRadarLayer();
const atmosphere = createAtmosphere();
const weather = createWeather();
// The atmosphere has its own id outside LayerId; the HUD and frame loop only need the common controller surface.
// Plug-in layers from web/src/layers/feeds/*.ts (each default-exports a factory), in file-name order.
const pluginModules = import.meta.glob<{ default: () => LayerController }>(['./layers/feeds/*.ts', '!./layers/feeds/_*.ts'], { eager: true });
const plugins = Object.keys(pluginModules).sort().map((k) => pluginModules[k].default());
const all: LayerController[] = [transit, bikes, radar, atmosphere as unknown as LayerController, ...plugins];
// ?layers=transit,bikes limits the layers (debugging/performance checks).
const only = new URLSearchParams(location.search).get('layers')?.split(',');
const controllers = only ? all.filter((c) => only.includes(c.id)) : all;

const grade = () => atmosphere.weatherGrade();
// Shareable camera: a link with #lat,lon,zoom,bearing,pitch opens on that view (ui/permalink.ts).
const shared = parseCameraHash(location.hash);

const map = new maplibregl.Map({
  container: 'map',
  style: buildStyle(new Date(), grade()),
  center: shared?.center ?? [BERLIN.center.lon, BERLIN.center.lat],
  zoom: shared?.zoom ?? 13.5,
  pitch: shared?.pitch ?? 60,
  bearing: shared?.bearing ?? -17,
  maxPitch: 80,
  maxBounds: [[12.7, 52.15], [14.15, 52.85]],
  attributionControl: { compact: true },
  hash: false, // our own #lat,lon,zoom,bearing,pitch (syncCameraHash below) instead of MapLibre's #zoom/lat/lon
  // Phones report DPR 3: rendering 3D buildings + deck layers at 3x is the biggest per-frame cost; 2x looks the same.
  // Also capped at a pixel budget, and lowered at runtime while frames are slow (map/quality.ts).
  pixelRatio: initialPixelRatio(),
});

(window as any).__map = map;
adaptPixelRatio(map);
attachFarBuildings(map); // city-wide far skyline below z13 (map/far-buildings.ts)
const overlay = new MapboxOverlay({ interleaved: true, layers: [], pickingRadius: 12, onClick: onPick, getCursor: ({ isHovering }) => (isHovering ? 'pointer' : 'grab') });
map.addControl(overlay as unknown as maplibregl.IControl);
budgetHoverPicking(overlay, map); // hover picks: none while the camera moves, at most ~11/s (map/hover.ts)
// Debug/test hook (used by headless checks): picking and controllers.
(window as any).__lb = { overlay, controllers };

const hud = mountHud({
  map,
  controllers,
  radar,
  weather,
  theme: () => themeFor(new Date(), grade()),
  credits: async () => (await getJSON<{ credits: string[] }>('/api/status')).credits,
});
hud.setLoading(0.15, 'Loading the city');
// Rewrite the hash when the camera settles; not while following a vehicle or in ambient mode.
let following = false;
hud.onFollowChange((f) => { following = f; });
syncCameraHash(map, () => following || ambientActive());
// Hard cap: the loader must never outlive a slow style/tile load or a missing feed.
const loaderCap = setTimeout(() => hud.hideLoading(), 12_000);

// ---------- selection ----------
// The HUD closes its card (button, Esc) by calling its own showSelection(null); wrap it so highlights clear too.
const showCard = hud.showSelection.bind(hud);
hud.showSelection = (sel) => {
  controllers.forEach((c) => c.setSelected?.(sel?.key ?? null));
  showCard(sel);
};
/** Moving things win a tap over static points under the same finger (food spots are everywhere in the centre). */
const PICK_FIRST = ['transit-vehicles', 'transit-vehicles-mid', 'transit-halo', 'aircraft-planes', 'aircraft-halo'];
function onPick(clicked: PickingInfo) {
  let info = clicked;
  try {
    const first = overlay.pickObject({ x: clicked.x, y: clicked.y, radius: 14, layerIds: PICK_FIRST });
    if (first) info = first;
  } catch { /* keep the original pick */ }
  // Layers with binary attributes (vehicles, planes) report no info.object, only layer + index; each controller's
  // select() checks its own layer ids, so ask them whenever something was picked.
  const picked = !!info.layer && (info.object != null || info.index >= 0);
  let sel: Selection | null = null;
  if (picked) {
    for (const c of controllers) {
      try { sel = c.select?.(info) ?? null; } catch (e) { console.warn(`[select] ${c.id}:`, e); }
      if (sel) break;
    }
  }
  hud.showSelection(sel);
}

// ---------- lighting: real sun + live weather ----------
// isStyleLoaded() is false while any tile is loading (almost always on this animated map), so track the style itself.
let styleReady = false;
const relight = () => { if (styleReady) { applyTimeOfDay(map, new Date(), grade()); applyFocus(map, focus.get()); } };
map.on('style.load', () => {
  styleReady = true;
  applyTimeOfDay(map, new Date(), grade());
  applyFocus(map, focus.get());
  controllers.forEach((c) => c.onStyleLoad?.(map));
});
setInterval(relight, 60_000);
(window as any).__relight = relight; // debug: re-apply the time-of-day light now (e.g. after moving a virtual clock)
atmosphere.onGradeChange(relight);

// ---------- start ----------
let started = false;
map.on('load', () => {
  hud.setLoading(0.55, 'Connecting live feeds');
  controllers.forEach((c) => c.start(map));
  // the user's own switches from earlier visits (core/layer-prefs.ts) win over the defaults
  const prefs = layerPrefs();
  for (const c of controllers) if (typeof prefs[c.id] === 'boolean' && prefs[c.id] !== c.visible) c.setVisible(prefs[c.id]);
  weather.start();
  started = true;
  // Hide the loader once transit has its first snapshot (or after a few seconds regardless).
  const hasTransit = controllers.includes(transit);
  const t0 = Date.now();
  const wait = setInterval(() => {
    hud.setLoading(Math.min(0.95, 0.6 + (Date.now() - t0) / 8000), hasTransit ? 'Placing trains, trams and buses' : 'Connecting live feeds');
    if (!hasTransit || transit.meta().updated || Date.now() - t0 > 6000) {
      clearInterval(wait);
      clearTimeout(loaderCap);
      hud.setLoading(1);
      hud.hideLoading();
    }
  }, 200);
});

// ---------- focus views (core/focus.ts) ----------
// A focus view hides every unrelated layer (remembering what was on), dims the city and lets the remaining layer
// filter itself. Back to "all" restores the previous layer choice.
let restoreVisible: Set<string> | null = null;
function setFocus(f: FocusId) {
  const view = focusView(f);
  if (f === 'all') {
    if (restoreVisible) for (const c of controllers) c.setVisible(restoreVisible.has(c.id));
    restoreVisible = null;
  } else {
    restoreVisible ??= new Set(controllers.filter((c) => c.visible).map((c) => c.id));
    for (const c of controllers) c.setVisible(c.id === 'atmosphere' ? restoreVisible.has(c.id) : view.layers.includes(c.id));
  }
  controllers.forEach((c) => c.setFocus?.(f));
  if (styleReady) applyFocus(map, f);
  hud.showSelection(null);
}
focus.on(setFocus);

// ---------- frame loop ----------
function frame() {
  if (started) {
    const now = Date.now();
    overlay.setProps({ layers: [...controllers.filter((c) => c.visible).flatMap((c) => c.deckLayers(now)), ...hud.deckLayers(now)] });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
