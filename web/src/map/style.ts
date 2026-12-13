// Map style: owned by the map-style module. The Living Berlin base map on OpenFreeMap vector tiles, lit by the
// real sun over Berlin and tinted by live weather. See theme.ts for the palette tokens the HUD can use.
import type maplibregl from 'maplibre-gl';
import { buildBerlinStyle, applyBerlinTheme } from './berlinStyle.ts';
import { themeFor } from './theme.ts';
import type { Weather } from './palette.ts';

export { sunPosition, type SunPosition } from './sun.ts';
export { themeFor, type Theme } from './theme.ts';
export type { Weather, ThemeMode } from './palette.ts';

/** Style for the map at a given time (and optional weather). Always a complete, loadable style object. */
export function buildStyle(date: Date = new Date(), weather?: Weather): string | maplibregl.StyleSpecification {
  return buildBerlinStyle(themeFor(date, weather));
}

/**
 * Called on style load and then every minute (and whenever the weather changes): updates colours, light and sky
 * for the sun position and weather, in place (no style reload). Only changed paint values are touched.
 */
export function applyTimeOfDay(map: maplibregl.Map, date: Date = new Date(), weather?: Weather): void {
  applyBerlinTheme(map, themeFor(date, weather));
}

/**
 * MapLibre layer id that raster overlays (rain radar) should be inserted before: the 3D buildings, so the overlay
 * drapes over ground, water and roads but sits under buildings and labels.
 */
export function overlayBeforeId(map: maplibregl.Map): string | undefined {
  if (map.getLayer('building-3d')) return 'building-3d';
  return map.getStyle().layers.find((l: { type: string }) => l.type === 'symbol')?.id;
}

/** First label layer id: insert MapLibre layers that should draw above buildings but below labels before this. */
export function labelsBeforeId(map: maplibregl.Map): string | undefined {
  return map.getStyle().layers.find((l: { type: string }) => l.type === 'symbol')?.id;
}
