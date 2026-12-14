// BER (Flughafen Berlin Brandenburg) on the base map: concrete runways at their real ~60 m width (a little wider
// when zoomed far out so they still read), narrower taxiways, concrete aprons, and up close the runway markings
// (threshold piano keys, touchdown zone, aiming points, dashed centreline, designators). At night: green threshold
// lights, white edge lights every 60 m, the 900 m approach-light lines and a sodium glow over the aprons. A
// "BER Airport" label from z8.
//
// Pavement comes from OpenFreeMap's `aeroway` layer; the markings and lights are laid along the real OSM runway
// centrelines by tools/build-airport.ts (web/src/assets/airport-ber.json). All © OpenStreetMap contributors (ODbL).
// Every paint value derives from the Palette, so applyTimeOfDay / applyFocus theme these layers like the others.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { Palette } from './palette.ts';
import { mix } from './palette.ts';
import airportData from '../assets/airport-ber.json';

export const AIRPORT_SRC = 'airport';
const SRC = 'openmaptiles';
const F_BOLD = ['Noto Sans Bold'];

type E = ExpressionSpecification;
const get = (k: string): E => ['get', k];
const cls = (...v: string[]): E => ['match', get('class'), v, true, false];
const kind = (...v: string[]): E => ['match', get('kind'), v, true, false];
const isLine: E = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const isPoly: E = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];

/** Metres → px (MapLibre 512 px tiles at BER's latitude): px = m · 2^z / M_PX. */
const M_PX = (40_075_016 * Math.cos((52.366 * Math.PI) / 180)) / 512;
/** Line width for `m` metres (number or data expression), exact from z12 up; `far` [zoom < 12, px] stops widen it
 *  when zoomed out so it still reads. */
const metres = (m: number | E, far: [number, number][] = []): E => {
  const at = (z: number) => (typeof m === 'number' ? (m * 2 ** z) / M_PX : (['*', m, 2 ** z / M_PX] as E));
  return ['interpolate', ['exponential', 2], ['zoom'], ...far.flat(), 12, at(12), 20, at(20)] as E;
};

export const airportSource = (): GeoJSONSourceSpecification => ({ type: 'geojson', data: airportData as GeoJSON.FeatureCollection, maxzoom: 16 });

/** 0 by day … 1 at night (the road glow strength), for lights and apron glow. */
const night = (p: Palette) => Math.min(1, p.glowOpacity / 0.2);

export function airportColors(p: Palette) {
  return {
    field: mix(p.grass, p.landInd, 0.35),
    apron: mix(p.roadMinor, p.land, 0.35),
    taxiway: mix(p.roadMinor, p.roadMotor, 0.4),
    runway: mix(p.roadMotor, p.casingMotor, 0.25),
    paint: mix('#f6f6f2', p.roadMotor, 0.25 + 0.35 * night(p)),
    taxiLine: mix('#e8c04a', p.roadMotor, 0.25 + 0.35 * night(p)),
  };
}

/** Ground layers: airfield, aprons, taxiways, runways and their markings (draw with the land cover). */
export function airportGround(p: Palette): LayerSpecification[] {
  const c = airportColors(p);
  const n = night(p);
  return [
    { id: 'aeroway-field', type: 'fill', source: SRC, 'source-layer': 'aeroway', minzoom: 8, filter: ['all', isPoly, cls('aerodrome')],
      paint: { 'fill-color': c.field, 'fill-opacity': 0.55 } },
    { id: 'aeroway-area', type: 'fill', source: SRC, 'source-layer': 'aeroway', minzoom: 8, filter: ['all', isPoly, cls('apron', 'runway', 'taxiway', 'helipad')],
      paint: { 'fill-color': ['match', get('class'), 'runway', c.runway, 'taxiway', c.taxiway, c.apron], 'fill-opacity': 0.95 } },
    // night: warm sodium glow over the aprons (soft edge from a blurred outline)
    { id: 'aeroway-apron-glow', type: 'line', source: SRC, 'source-layer': 'aeroway', minzoom: 9, filter: ['all', isPoly, cls('apron')],
      layout: { visibility: n > 0.05 ? 'visible' : 'none', 'line-join': 'round' },
      paint: { 'line-color': p.glow, 'line-width': metres(90, [[9, 6], [11, 10]]), 'line-blur': metres(90, [[9, 6], [11, 10]]), 'line-opacity': 0.55 * n } },
    { id: 'aeroway-apron-light', type: 'fill', source: SRC, 'source-layer': 'aeroway', minzoom: 9, filter: ['all', isPoly, cls('apron')],
      layout: { visibility: n > 0.05 ? 'visible' : 'none' },
      paint: { 'fill-color': p.glow, 'fill-opacity': 0.28 * n, 'fill-antialias': false } },
    { id: 'aeroway-taxiway', type: 'line', source: SRC, 'source-layer': 'aeroway', minzoom: 10, filter: ['all', isLine, cls('taxiway')],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': c.taxiway, 'line-width': metres(23, [[10, 0.8], [11, 1.2]]) } },
    { id: 'aeroway-runway', type: 'line', source: SRC, 'source-layer': 'aeroway', minzoom: 8, filter: ['all', isLine, cls('runway')],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': c.runway, 'line-width': metres(60, [[8, 1.5], [10, 3], [11, 4]]) } },
    // markings, real size, from z13
    { id: 'airport-taxi-centre', type: 'line', source: SRC, 'source-layer': 'aeroway', minzoom: 14.5, filter: ['all', isLine, cls('taxiway')],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': c.taxiLine, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14.5, 0.6, 16, 1, 18, 3], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 14.5, 0, 15, 0.9] } },
    { id: 'airport-markings', type: 'line', source: AIRPORT_SRC, minzoom: 12.5, filter: ['all', isLine, kind('key', 'aim', 'tdz', 'edge')],
      paint: {
        'line-color': c.paint,
        'line-width': metres(['match', get('kind'), 'key', 1.8, 'aim', 10, 'tdz', 3, 1] as E),
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 12.5, 0, 13.5, 0.95],
      } },
    { id: 'airport-centreline', type: 'line', source: AIRPORT_SRC, minzoom: 13, filter: ['all', isLine, kind('centre')],
      paint: { 'line-color': c.paint, 'line-width': ['interpolate', ['exponential', 2], ['zoom'], 13, 0.5, 15, 1.1, 20, (0.9 * 2 ** 20) / M_PX], 'line-dasharray': [33, 22], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.95] } },
  ] as LayerSpecification[];
}

/** Night lights: threshold (green), runway edge (warm white), approach lines (white), with a soft halo. */
export function airportLights(p: Palette): LayerSpecification[] {
  const n = night(p);
  const color: E = ['match', get('kind'), 'threshold-light', '#62ff9a', 'approach-light', '#f4f7ff', '#ffe9c4'] as E;
  const lights: E = ['all', ['==', ['geometry-type'], 'Point'], kind('edge-light', 'approach-light', 'threshold-light')];
  const vis = n > 0.05 ? 'visible' : 'none';
  return [
    { id: 'airport-light-halo', type: 'circle', source: AIRPORT_SRC, minzoom: 10, filter: lights,
      layout: { visibility: vis },
      paint: {
        'circle-color': color, 'circle-blur': 1, 'circle-pitch-alignment': 'map',
        'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 10, 2.5, 13, 4, 16, 10],
        'circle-opacity': 0.35 * n,
      } },
    { id: 'airport-lights', type: 'circle', source: AIRPORT_SRC, minzoom: 10, filter: lights,
      layout: { visibility: vis },
      paint: {
        'circle-color': color, 'circle-blur': 0.4,
        'circle-radius': ['interpolate', ['exponential', 1.6], ['zoom'], 10, 0.8, 13, 1.3, 16, 3],
        'circle-opacity': n,
      } },
  ] as LayerSpecification[];
}

/** "BER Airport" from z8, runway designators painted on the tarmac up close. */
export function airportLabels(p: Palette): LayerSpecification[] {
  const c = airportColors(p);
  return [
    { id: 'airport-designator', type: 'symbol', source: AIRPORT_SRC, minzoom: 14, filter: kind('designator'),
      layout: {
        'text-field': get('ref'), 'text-font': F_BOLD, 'text-rotate': get('rot'),
        'text-rotation-alignment': 'map', 'text-pitch-alignment': 'map', 'text-allow-overlap': true, 'text-ignore-placement': true,
        // ~18 m tall numbers
        'text-size': ['interpolate', ['exponential', 2], ['zoom'], 14, (18 * 2 ** 14) / M_PX, 18, (18 * 2 ** 18) / M_PX],
      },
      paint: { 'text-color': c.paint } },
    { id: 'label-airport', type: 'symbol', source: SRC, 'source-layer': 'aerodrome_label', minzoom: 8, maxzoom: 15, filter: ['has', 'iata'],
      layout: {
        'text-field': ['concat', get('iata'), ' Airport'], 'text-font': F_BOLD,
        'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 12, 14, 15, 15], 'text-letter-spacing': 0.12,
        'text-allow-overlap': false, 'symbol-sort-key': 0,
      },
      paint: { 'text-color': p.labelInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.8, 'text-halo-blur': 0.8 } },
  ] as LayerSpecification[];
}
