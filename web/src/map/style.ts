// Map style: owned by the map-style module. Stub until replaced: OpenFreeMap Liberty.
import type maplibregl from 'maplibre-gl';

/** Style for the map at a given time (day/night). Must always return a loadable style. */
export function buildStyle(_date: Date = new Date()): string | maplibregl.StyleSpecification {
  return 'https://tiles.openfreemap.org/styles/liberty';
}

/** Called on style load and then every minute: adjust lighting/colours for the time of day. */
export function applyTimeOfDay(_map: maplibregl.Map, _date: Date = new Date()): void {}

/** MapLibre layer id that raster overlays (rain radar) should be inserted before. */
export function overlayBeforeId(map: maplibregl.Map): string | undefined {
  return map.getStyle().layers.find((l: { type: string }) => l.type === 'symbol')?.id;
}
