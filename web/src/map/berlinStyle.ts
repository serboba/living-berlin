// The Living Berlin base-map style: built from a Theme, and updated live (no style reload) by diffing paint values.
import type maplibregl from 'maplibre-gl';
import type { StyleSpecification, LightSpecification, SkySpecification, LayerSpecification } from 'maplibre-gl';
import { buildLayers, SRC } from './layers.ts';
import type { Theme } from './theme.ts';
import { ensureWindowImages } from './windows.ts';
import { FAR_LAYER, FAR_SRC, farSource } from './far-buildings.ts';
import { AIRPORT_SRC, airportSource } from './airport.ts';

export const STYLE_NAME = 'living-berlin';

function lightFor(t: Theme): LightSpecification {
  const { altitude, azimuth } = t.sun;
  // Above the horizon: light from the sun. Below: blend to a soft "moon/sky-glow" light from high in the south-west.
  const k = Math.max(0, Math.min(1, (altitude + 2) / 6)); // 0 night .. 1 sun up
  // Keep the light fairly high so roofs stay a touch brighter than the sunlit walls (reads as daylight from above);
  // the low sun still shows in which walls are lit.
  const sunPolar = Math.max(25, Math.min(48, 90 - altitude));
  const polar = sunPolar * k + 35 * (1 - k);
  const az = k > 0.5 ? azimuth : 215;
  return { anchor: 'map', position: [1.5, az, polar], color: t.palette.lightColor, intensity: t.palette.lightIntensity };
}

function skyFor(t: Theme): SkySpecification {
  const p = t.palette;
  return {
    'sky-color': p.sky,
    'horizon-color': p.horizon,
    'fog-color': p.fog,
    'sky-horizon-blend': p.skyHorizonBlend,
    'horizon-fog-blend': p.horizonFogBlend,
    'fog-ground-blend': p.fogGroundBlend,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, p.atmosphereBlend, 10, p.atmosphereBlend, 12, 0],
  };
}

export function buildBerlinStyle(t: Theme): StyleSpecification {
  return {
    version: 8,
    name: STYLE_NAME,
    metadata: { 'living-berlin:mode': t.mode },
    sources: { [SRC]: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' }, [FAR_SRC]: farSource(), [AIRPORT_SRC]: airportSource() },
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    light: lightFor(t),
    sky: skyFor(t),
    layers: buildLayers(t.palette),
  };
}

// Last applied values per map, so a minute tick only touches what changed.
// Keyed by the map's internal Style object, so a setStyle() starts from a clean slate.
const applied = new WeakMap<object, Map<string, string>>();
export const styleKey = (map: maplibregl.Map): object => (map as unknown as { style?: object }).style ?? map;
const themes = new WeakMap<object, Theme>();

/** The theme last applied to the map's current style (null before the first applyBerlinTheme). */
export const appliedTheme = (map: maplibregl.Map): Theme | null => themes.get(styleKey(map)) ?? null;

/** Live-update an already loaded Living Berlin style to a theme. No-op for foreign styles. */
export function applyBerlinTheme(map: maplibregl.Map, t: Theme): void {
  if (!map.getLayer('building-3d') || !map.getLayer('road-fill')) return; // not our style
  const sk = styleKey(map);
  themes.set(sk, t);
  let seen = applied.get(sk);
  if (!seen) applied.set(sk, (seen = new Map()));
  const set = (key: string, value: unknown, fn: () => void) => {
    const j = JSON.stringify(value);
    if (seen!.get(key) === j) return;
    seen!.set(key, j);
    fn();
  };
  const windows = t.palette.windows > 0.5;
  if (windows) ensureWindowImages(map);
  set('windows', windows, () => {
    if (windows) return; // the pattern itself is set by the loop below
    map.setPaintProperty('building-3d', 'fill-extrusion-pattern', undefined);
    seen!.delete('building-3d|fill-extrusion-pattern');
    if (map.getLayer(FAR_LAYER)) map.setPaintProperty(FAR_LAYER, 'fill-extrusion-pattern', undefined);
    seen!.delete(`${FAR_LAYER}|fill-extrusion-pattern`);
  });
  for (const layer of buildLayers(t.palette, windows) as (LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown> })[]) {
    if (!map.getLayer(layer.id)) continue;
    for (const [prop, value] of Object.entries(layer.paint ?? {})) {
      set(`${layer.id}|${prop}`, value, () => map.setPaintProperty(layer.id, prop, value, { validate: false }));
    }
    const vis = layer.layout?.visibility;
    if (vis) set(`${layer.id}|visibility`, vis, () => map.setLayoutProperty(layer.id, 'visibility', vis));
  }
  set('light', lightFor(t), () => map.setLight(lightFor(t)));
  set('sky', skyFor(t), () => map.setSky(skyFor(t)));
}
