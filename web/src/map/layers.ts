// Layer definitions for the Living Berlin base map (OpenMapTiles schema on OpenFreeMap tiles).
// Every paint value is derived from a Palette, so applyTimeOfDay can recompute and diff them live.
import type { LayerSpecification, ExpressionSpecification } from 'maplibre-gl';
import type { Palette } from './palette.ts';
import { mix, scale } from './palette.ts';

export const SRC = 'openmaptiles';
const F_REG = ['Noto Sans Regular'];
const F_BOLD = ['Noto Sans Bold'];
const F_ITAL = ['Noto Sans Italic'];

type E = ExpressionSpecification;
const get = (k: string): E => ['get', k];
const cls = (...v: string[]): E => ['match', get('class'), v, true, false];
const notBrunnel: E = ['match', ['coalesce', get('brunnel'), ''], ['bridge', 'tunnel'], false, true];
const isBrunnel = (b: string): E => ['==', ['coalesce', get('brunnel'), ''], b];
const isLine: E = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const isPoly: E = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];

/** Width (px) by zoom, exponential: pass [zoom, width] pairs. */
const width = (...stops: number[]): E => ['interpolate', ['exponential', 1.6], ['zoom'], ...stops] as E;
/** Casing: the same stops, each widened by `extra` px (scaled down at low zoom). */
const casing = (stops: number[], extra: number): E =>
  width(...stops.flatMap((v, i) => (i % 2 ? [v + extra * Math.min(1, Math.max(0.3, (stops[i - 1] - 11) / 5))] : [v])));

const HEIGHT: E = ['coalesce', get('render_height'), 10];
const BASE: E = ['coalesce', get('render_min_height'), 0];
// Stable per-building variant 0..7. OpenMapTiles ids are osm_id*10 + type, so drop the last digit and scramble.
const VARIANT: E = ['%', ['floor', ['*', ['%', ['floor', ['/', ['coalesce', ['to-number', ['id'], 0], ['*', HEIGHT, 7.31]], 10]], 9973], 2.6180339]], 8];

/** Per-building colour: height class (low / mid / tall) x 8 variants, some of which are "lit" at night. */
export function buildingColor(p: Palette): E {
  // lit: [variant, bLit index, strength]
  const cls8 = (base: string[], lit: [number, number, number][]): E => {
    const out: (string | number)[] = [];
    for (let i = 0; i < 8; i++) {
      let c = base[i % 4];
      const l = lit.find(([v]) => v === i);
      if (l) c = mix(c, p.bLit[l[1]], p.litMix * l[2]);
      out.push(i, c);
    }
    return ['match', VARIANT, ...out, base[0]] as E;
  };
  // homes: warm amber windows; tall towers: cool office light
  return ['step', HEIGHT,
    cls8(p.bLow, [[1, 0, 1], [4, 1, 0.9], [6, 0, 0.6]]),
    22, cls8(p.bMid, [[2, 1, 1], [5, 0, 0.9], [7, 2, 0.7]]),
    60, cls8(p.bTall, [[3, 2, 1], [6, 2, 0.8], [1, 1, 0.7]]),
  ] as E;
}

/** Night wall pattern per building: homes warm (some sparse, some Altbau), mid-rise a mix with offices, towers glass
 *  and offices. See windows.ts. */
export function buildingPattern(): E {
  return ['step', HEIGHT,
    ['match', VARIANT, [0, 3, 6], 'lb-win-sparse', [2, 7], 'lb-win-mixed', 'lb-win-warm'],
    22, ['match', VARIANT, [0, 5], 'lb-win-sparse', [1, 4], 'lb-win-office', [3], 'lb-win-mixed', 'lb-win-warm'],
    60, ['match', VARIANT, [2, 5], 'lb-win-warm', [0, 3, 6], 'lb-win-tower', 'lb-win-office'],
  ] as E;
}

/** `windows`: use the lit-windows wall pattern (needs ensureWindowImages first). */
export function buildLayers(p: Palette, windows = false): LayerSpecification[] {
  const roadLine = (id: string, filter: E, color: string, w: E, extra: Partial<LayerSpecification> & { paint?: Record<string, unknown> } = {}): LayerSpecification => ({
    id, type: 'line', source: SRC, 'source-layer': 'transportation', filter,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    ...(extra as object),
    paint: { 'line-color': color, 'line-width': w, ...(extra.paint ?? {}) },
  } as LayerSpecification);

  const sMotor = [8, 0.8, 12, 2.4, 14, 5, 16, 11, 18, 30];
  const sMajor = [9, 0.5, 12, 1.6, 14, 4, 16, 9, 18, 26];
  const sSec = [11, 0.4, 13, 1.4, 15, 4.5, 17, 10, 18, 18];
  const sMinor = [12.5, 0.3, 14, 1.2, 16, 4, 18, 12];
  const [wMotor, wMajor, wSec, wMinor] = [sMotor, sMajor, sSec, sMinor].map((st) => width(...st));
  const glowW = width(10, 4, 13, 10, 15, 22, 17, 44);

  const roadSet = (prefix: string, brunnel: E, opacity = 1): LayerSpecification[] => {
    const op = { 'line-opacity': opacity };
    return [
      roadLine(`${prefix}-minor-casing`, ['all', brunnel, cls('minor', 'service')], p.casing, casing(sMinor, 1.4), { minzoom: 14, paint: op }),
      roadLine(`${prefix}-sec-casing`, ['all', brunnel, cls('secondary', 'tertiary')], p.casing, casing(sSec, 2), { minzoom: 12, paint: op }),
      roadLine(`${prefix}-major-casing`, ['all', brunnel, cls('primary', 'trunk')], p.casing, casing(sMajor, 2.4), { minzoom: 11, paint: op }),
      roadLine(`${prefix}-motor-casing`, ['all', brunnel, cls('motorway')], p.casingMotor, casing(sMotor, 2.6), { minzoom: 10, paint: op }),
      roadLine(`${prefix}-path`, ['all', brunnel, cls('path', 'pedestrian', 'track')], p.roadPath, width(14, 0.4, 16, 1.2, 18, 3), { minzoom: 14.5, paint: { 'line-opacity': 0.8 * opacity } }),
      roadLine(`${prefix}-minor`, ['all', brunnel, cls('minor', 'service')], p.roadMinor, wMinor, { minzoom: 12.5, paint: op }),
      roadLine(`${prefix}-sec`, ['all', brunnel, cls('secondary', 'tertiary')], p.roadSecondary, wSec, { minzoom: 11, paint: op }),
      roadLine(`${prefix}-major`, ['all', brunnel, cls('primary', 'trunk')], p.roadMajor, wMajor, { minzoom: 8, paint: op }),
      roadLine(`${prefix}-motor`, ['all', brunnel, cls('motorway')], p.roadMotor, wMotor, { minzoom: 6, paint: op }),
    ];
  };

  const glowOn = p.glowOpacity > 0.01 ? 'visible' : 'none';

  return [
    { id: 'background', type: 'background', paint: { 'background-color': p.land } },

    // ---------- ground ----------
    { id: 'landuse-residential', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: cls('residential', 'suburb', 'neighbourhood'), paint: { 'fill-color': ['interpolate', ['linear'], ['zoom'], 10, scale(p.landRes, 0.93), 13.5, p.landRes] } },
    { id: 'landuse-commercial', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: cls('commercial', 'retail'), paint: { 'fill-color': p.landCom } },
    { id: 'landuse-industrial', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: cls('industrial', 'railway', 'garages', 'quarry'), paint: { 'fill-color': p.landInd } },
    { id: 'landcover-farmland', type: 'fill', source: SRC, 'source-layer': 'landcover', filter: cls('farmland'), paint: { 'fill-color': p.farmland } },
    { id: 'landcover-grass', type: 'fill', source: SRC, 'source-layer': 'landcover', filter: cls('grass'), paint: { 'fill-color': p.grass } },
    { id: 'park', type: 'fill', source: SRC, 'source-layer': 'park', filter: isPoly, paint: { 'fill-color': p.park } },
    { id: 'landuse-cemetery', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: cls('cemetery'), paint: { 'fill-color': p.cemetery } },
    { id: 'landuse-pitch', type: 'fill', source: SRC, 'source-layer': 'landuse', filter: cls('pitch', 'stadium', 'playground'), paint: { 'fill-color': p.pitch } },
    { id: 'landcover-wood', type: 'fill', source: SRC, 'source-layer': 'landcover', filter: cls('wood', 'forest'), paint: { 'fill-color': p.wood, 'fill-antialias': false } },
    { id: 'landcover-sand', type: 'fill', source: SRC, 'source-layer': 'landcover', filter: cls('sand', 'beach'), paint: { 'fill-color': p.sand } },
    { id: 'aeroway-area', type: 'fill', source: SRC, 'source-layer': 'aeroway', minzoom: 10, filter: isPoly, paint: { 'fill-color': p.landInd, 'fill-opacity': 0.8 } },
    { id: 'aeroway-runway', type: 'line', source: SRC, 'source-layer': 'aeroway', minzoom: 10, filter: ['all', isLine, cls('runway', 'taxiway')], paint: { 'line-color': p.roadMinor, 'line-width': width(10, 1, 14, 12, 16, 40) } },

    // ---------- water ----------
    { id: 'waterway', type: 'line', source: SRC, 'source-layer': 'waterway', filter: ['!=', ['coalesce', get('brunnel'), ''], 'tunnel'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.waterway, 'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 10, 0.6, 14, 2, 18, 8] } },
    { id: 'water', type: 'fill', source: SRC, 'source-layer': 'water', filter: ['!=', ['coalesce', get('brunnel'), ''], 'tunnel'], paint: { 'fill-color': p.water } },
    { id: 'water-edge', type: 'line', source: SRC, 'source-layer': 'water', minzoom: 11, filter: ['!=', ['coalesce', get('brunnel'), ''], 'tunnel'], paint: { 'line-color': p.waterEdge, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 15, 1.6, 18, 3], 'line-blur': ['interpolate', ['linear'], ['zoom'], 11, 0.5, 16, 2], 'line-opacity': 0.75 } },

    // ---------- rail (subtle) ----------
    { id: 'rail', type: 'line', source: SRC, 'source-layer': 'transportation', minzoom: 11, filter: ['all', cls('rail', 'transit'), ['!=', ['coalesce', get('brunnel'), ''], 'tunnel']], paint: { 'line-color': p.rail, 'line-opacity': p.railOpacity, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 1.4, 18, 2.5] } },
    { id: 'rail-ties', type: 'line', source: SRC, 'source-layer': 'transportation', minzoom: 15, filter: ['all', cls('rail', 'transit'), ['!=', ['coalesce', get('brunnel'), ''], 'tunnel']], paint: { 'line-color': p.rail, 'line-opacity': p.railOpacity * 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 3, 18, 7], 'line-dasharray': [0.2, 2.5] } },

    // ---------- roads ----------
    // tunnels: faint ghost of the road
    roadLine('tunnel-major', ['all', isBrunnel('tunnel'), cls('motorway', 'trunk', 'primary', 'secondary')], p.roadSecondary, wSec, { minzoom: 12, paint: { 'line-opacity': 0.35, 'line-dasharray': [1, 1] } }),
    // night: warm sodium glow under the major roads
    roadLine('road-glow', ['all', ['!=', ['coalesce', get('brunnel'), ''], 'tunnel'], cls('motorway', 'trunk', 'primary')], p.glow, glowW, { minzoom: 10, layout: { visibility: glowOn, 'line-cap': 'round', 'line-join': 'round' } as never, paint: { 'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 10, 17, 22], 'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, p.glowOpacity * 0.5, 14, p.glowOpacity * 0.35, 17, p.glowOpacity * 0.25] } }),
    ...roadSet('road', notBrunnel),
    ...roadSet('bridge', isBrunnel('bridge')),

    // ---------- buildings ----------
    // Contact shadow: a soft dark blur along each footprint (the inner half hides under the walls), so buildings sit on
    // the ground and courtyards and narrow streets darken like ambient occlusion. One cheap line layer, close up only.
    { id: 'building-ao', type: 'line', source: SRC, 'source-layer': 'building', minzoom: 14,
      filter: ['all', ['!', ['has', 'hide_3d']], ['<=', BASE, 0]],
      layout: { visibility: 'visible', 'line-join': 'round' },
      paint: {
        'line-color': p.ao,
        // ~8 m wide (4 m on the ground), in px by zoom
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14, 3, 16, 11, 18, 44],
        'line-blur': ['interpolate', ['exponential', 2], ['zoom'], 14, 2.5, 16, 9, 18, 36],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 14.8, p.aoOpacity],
      } },
    { id: 'building-3d', type: 'fill-extrusion', source: SRC, 'source-layer': 'building', minzoom: 13, filter: ['!', ['has', 'hide_3d']],
      paint: {
        'fill-extrusion-color': buildingColor(p),
        ...(windows ? { 'fill-extrusion-pattern': buildingPattern() } : {}),
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 13.4, HEIGHT],
        'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 13, 0, 13.4, BASE],
        'fill-extrusion-opacity': 1,
        'fill-extrusion-vertical-gradient': true,
      } },

    // Night only, close up: a thin dark cap over each roof, so the lit-windows pattern shows on the walls but not
    // the roofs. Zoomed out, the roofs keep the pattern and read as a carpet of city lights.
    { id: 'building-roof', type: 'fill-extrusion', source: SRC, 'source-layer': 'building', minzoom: 14.3, filter: ['!', ['has', 'hide_3d']],
      layout: { visibility: windows ? 'visible' : 'none' },
      paint: {
        'fill-extrusion-color': p.roof,
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 13.4, ['+', HEIGHT, 0.6]],
        'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 13, 0, 13.4, ['max', BASE, HEIGHT]],
        'fill-extrusion-opacity': 1,
        'fill-extrusion-vertical-gradient': false,
      } },

    // ---------- labels ----------
    ...(['point', 'line'] as const).map((pl) => ({ id: `label-water-${pl}`, type: 'symbol', source: SRC, 'source-layer': 'water_name', minzoom: 10.5, ...(pl === 'point' ? { maxzoom: 14 } : {}),
      filter: pl === 'line' ? isLine : ['!', isLine],
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_ITAL, 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 16, 14], 'text-letter-spacing': 0.18, 'symbol-placement': pl, 'symbol-spacing': 400, 'text-max-width': 6 },
      paint: { 'text-color': p.waterInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.2, 'text-halo-blur': 0.6 } })),
    { id: 'label-river', type: 'symbol', source: SRC, 'source-layer': 'waterway', minzoom: 12.5, filter: ['all', isLine, cls('river', 'canal')],
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_ITAL, 'text-size': ['interpolate', ['linear'], ['zoom'], 13, 11, 17, 14], 'text-letter-spacing': 0.2, 'symbol-placement': 'line', 'symbol-spacing': 500 },
      paint: { 'text-color': p.waterInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.2, 'text-halo-blur': 0.6 } },
    { id: 'label-street', type: 'symbol', source: SRC, 'source-layer': 'transportation_name', minzoom: 15, filter: cls('primary', 'secondary', 'tertiary', 'trunk'),
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_REG, 'text-size': ['interpolate', ['linear'], ['zoom'], 15, 10.5, 18, 13], 'text-letter-spacing': 0.06, 'symbol-placement': 'line', 'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport', 'symbol-spacing': 350 },
      paint: { 'text-color': p.streetInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.4, 'text-halo-blur': 0.5 } },
    { id: 'label-quarter', type: 'symbol', source: SRC, 'source-layer': 'place', minzoom: 13.5, maxzoom: 17, filter: cls('quarter', 'neighbourhood'),
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_REG, 'text-size': ['interpolate', ['linear'], ['zoom'], 13.5, 10.5, 16, 12.5], 'text-letter-spacing': 0.14, 'text-transform': 'uppercase', 'text-max-width': 8, 'text-padding': 6 },
      paint: { 'text-color': p.districtInk, 'text-opacity': 0.8, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.4, 'text-halo-blur': 0.8 } },
    { id: 'label-district', type: 'symbol', source: SRC, 'source-layer': 'place', minzoom: 10.5, maxzoom: 15.5, filter: cls('suburb', 'borough'),
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_BOLD, 'text-size': ['interpolate', ['linear'], ['zoom'], 10.5, 10.5, 13, 13, 15, 15], 'text-letter-spacing': 0.32, 'text-transform': 'uppercase', 'text-max-width': 9, 'text-padding': 10 },
      paint: { 'text-color': p.districtInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.6, 'text-halo-blur': 1,
        'text-opacity': ['interpolate', ['linear'], ['zoom'], 10.5, 0.85, 14.5, 0.9, 15.5, 0] } },
    { id: 'label-city', type: 'symbol', source: SRC, 'source-layer': 'place', maxzoom: 11.5, filter: cls('city', 'town'),
      layout: { 'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': F_BOLD, 'text-size': ['interpolate', ['linear'], ['zoom'], 6, 12, 10, 20], 'text-letter-spacing': 0.45, 'text-transform': 'uppercase' },
      paint: { 'text-color': p.labelInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.8, 'text-halo-blur': 1 } },
  ] as LayerSpecification[];
}

