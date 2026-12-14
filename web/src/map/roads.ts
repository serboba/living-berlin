// Streets for the Living Berlin base map (OpenMapTiles `transportation` layer on OpenFreeMap tiles).
//
// Zoomed out (< z13) the road network is a quiet set of thin lines, so the transit lines stay the hero. Zoomed in,
// roads become real streets: widths in real metres (exponential base-2 zoom interpolation, so they scale with the
// map), asphalt carriageways with pale sidewalks and kerbs, white lane edges and dashed centre lines, Berlin's red
// cycle tracks, pale paving for footways and pedestrian areas, tram rails set into the street, bridges with a soft
// drop shadow and faded tunnels. All colours come from the Palette, so day/night relighting and weather apply.
import type { LayerSpecification, ExpressionSpecification } from 'maplibre-gl';
import type { Palette } from './palette.ts';

type E = ExpressionSpecification;
const SRC = 'openmaptiles';
const get = (k: string): E => ['get', k];
const cls = (...v: string[]): E => ['match', get('class'), v, true, false];
const sub = (...v: string[]): E => ['match', ['coalesce', get('subclass'), ''], v, true, false];
const brunnel = (b: string): E => ['==', ['coalesce', get('brunnel'), ''], b];
const notBrunnel: E = ['match', ['coalesce', get('brunnel'), ''], ['bridge', 'tunnel'], false, true];
const isLine: E = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const isPoly: E = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
const isRamp: E = ['==', ['coalesce', get('ramp'), 0], 1];
const isOneway: E = ['match', ['coalesce', get('oneway'), 0], [1, -1], true, false];

/** Pixels per metre at a zoom, at Berlin's latitude (512 px tiles): 2^z / (40075016.7 * cos 52.5° / 512). */
const pxPerM = (z: number): number => 2 ** z / 47652;
/** A zoom expression that keeps a width of `m` metres (feature expression allowed) from `fromZoom` up. */
const metric = (m: number | E, fromZoom = 13, low: [number, number | E][] = []): E =>
  ['interpolate', ['exponential', 2], ['zoom'],
    ...low.flat(),
    fromZoom, typeof m === 'number' ? m * pxPerM(fromZoom) : ['*', m, pxPerM(fromZoom)],
    22, typeof m === 'number' ? m * pxPerM(22) : ['*', m, pxPerM(22)],
  ] as E;

// ---------- street geometry, in metres ----------
const MOTOR = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'busway'];
/** Carriageway width (kerb to kerb). Major roads mapped as one-way are usually one half of a dual carriageway. */
const CARRIAGEWAY: E = ['case',
  isRamp, ['match', get('class'), ['motorway', 'trunk'], 7, 6.5],
  ['match', get('class'),
    'motorway', ['case', isOneway, 15, 25],
    'trunk', ['case', isOneway, 13, 22],
    'primary', ['case', isOneway, 11, 18],
    'secondary', ['case', isOneway, 9, 14],
    'tertiary', ['case', isOneway, 8.5, 11],
    'minor', 8,
    'busway', 7,
    'service', ['match', ['coalesce', get('service'), ''], ['driveway', 'parking_aisle', 'alley', 'drive-through'], 3.2, 4.5],
    5]];
/** Sidewalk (or hard shoulder) per side, drawn as the casing. */
const SIDEWALK: E = ['case',
  isRamp, 0.8,
  ['match', get('class'),
    'motorway', 1.4, 'trunk', 2.2, 'primary', 4.5, 'secondary', 4, 'tertiary', 3.5, 'minor', 3, 'busway', 1.5, 'service', 0.5,
    1]];
const CASING_W: E = ['+', CARRIAGEWAY, ['*', 2, SIDEWALK]];
/** Draw order inside one layer: bigger roads on top at junctions. */
const RANK: E = ['match', get('class'), 'motorway', 8, 'trunk', 7, 'primary', 6, 'secondary', 5, 'tertiary', 4, 'busway', 3, 'minor', 2, 'service', 1, 0];

/** Zoomed-out widths (px) per class, before the metric widths take over at z13.5. */
const lowW = (motorway: number, major: number, sec: number, ter: number, minor: number, service: number): E =>
  ['match', get('class'), 'motorway', motorway, ['trunk', 'primary'], major, 'secondary', sec, 'tertiary', ter, ['minor', 'busway'], minor, 'service', service, 0];
const ROAD_LOW: [number, number | E][] = [
  [8, lowW(0.8, 0.5, 0, 0, 0, 0)],
  [11, lowW(1.6, 1.1, 0.7, 0.45, 0, 0)],
  [12, lowW(2.2, 1.6, 1.1, 0.8, 0.35, 0)],
];
const roadW = metric(CARRIAGEWAY, 13.5, ROAD_LOW);
const casingW = metric(CASING_W, 13.5, [
  [8, lowW(1.6, 0, 0, 0, 0, 0)],
  [11, lowW(2.6, 2, 1.4, 0, 0, 0)],
  [12, lowW(3.4, 2.6, 2, 1.5, 0, 0)],
]);

/** Footways, cycleways, steps, tracks (metres). */
const PATH_W: E = ['match', ['coalesce', get('subclass'), ''],
  'pedestrian', 5, 'cycleway', 2.2, 'footway', 2.4, 'steps', 2.6, 'bridleway', 2, 'platform', 3, 'corridor', 2.2, 2];
const pathW = metric(['case', cls('track'), 3, PATH_W], 15, [[14, 0.3]]);

export interface RoadLayers {
  /** Polygons and lines under everything else (pedestrian areas, bridge decks, tunnels, night glow). */
  under: LayerSpecification[];
  /** Ground-level and bridge streets (casings, paths, asphalt, markings, tram rails). */
  streets: LayerSpecification[];
  /** Along-the-line street names. */
  labels: LayerSpecification[];
}

/** All road layers, every paint value derived from the palette (so applyBerlinTheme can diff them live). */
export function buildRoadLayers(p: Palette): RoadLayers {
  const motorFilter = (b: E): E => ['all', isLine, b, cls(...MOTOR)];
  const line = (id: string, filter: E, paint: Record<string, unknown>, extra: Record<string, unknown> = {}): LayerSpecification => {
    const { layout, ...rest } = extra as { layout?: Record<string, unknown> };
    return {
      id, type: 'line', source: SRC, 'source-layer': 'transportation', filter,
      layout: { 'line-cap': 'round', 'line-join': 'round', ...(layout ?? {}) },
      paint, ...rest,
    } as LayerSpecification;
  };

  // Colours: a quiet network colour zoomed out, asphalt from z14.5.
  const asphalt: E = ['match', get('class'), 'motorway', p.roadMotor, ['trunk', 'primary'], p.roadMajor, ['secondary', 'tertiary'], p.roadSecondary, p.roadMinor];
  const network: E = ['match', get('class'), ['motorway', 'trunk', 'primary'], p.roadLowMajor, p.roadLowMinor];
  const fillColor: E = ['interpolate', ['linear'], ['zoom'], 12.8, network, 14.6, asphalt];
  const sidewalk: E = ['match', get('class'), ['motorway', 'trunk'], p.casingMotor, p.casing];
  const casingColor: E = ['interpolate', ['linear'], ['zoom'], 12.8, p.casingLow, 14.6, sidewalk];
  const pathColor: E = ['case', sub('cycleway'), p.roadCycle, sub('steps'), p.kerb, p.roadPath];

  const MAJOR = ['motorway', 'trunk', 'primary', 'secondary'];
  const fadeIn = (z0: number, z1: number, v: number): E => ['interpolate', ['linear'], ['zoom'], z0, 0, z1, v];
  const glowOn = p.glowOpacity > 0.01 ? 'visible' : 'none';

  /** One level of streets (ground or bridges). */
  const level = (prefix: string, b: E): LayerSpecification[] => [
    line(`${prefix}-casing`, motorFilter(b), { 'line-color': casingColor, 'line-width': casingW }, { minzoom: 8, layout: { 'line-sort-key': RANK } }),
    line(`${prefix}-path`, ['all', isLine, b, cls('path', 'track')], {
      'line-color': pathColor, 'line-width': pathW, 'line-opacity': fadeIn(14, 15, 1),
    }, { minzoom: 14 }),
    line(`${prefix}-fill`, motorFilter(b), { 'line-color': fillColor, 'line-width': roadW }, { minzoom: 8, layout: { 'line-sort-key': RANK } }),
    // night: warm street-lamp light pooled on the asphalt
    line(`${prefix}-lamp`, ['all', motorFilter(b), cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor')], {
      'line-color': p.glow, 'line-width': roadW, 'line-blur': metric(['*', CARRIAGEWAY, 0.45], 13.5),
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, ['*', p.glowOpacity, ['match', get('class'), 'minor', 0.6, 1.1]]],
    }, { minzoom: 13, layout: { visibility: glowOn } }),
    // kerb stones: a thin edge line along both sides of the carriageway
    line(`${prefix}-kerb`, ['all', motorFilter(b), ['!', cls('motorway')]], {
      'line-color': p.kerb, 'line-width': metric(0.35, 15.5), 'line-gap-width': roadW, 'line-opacity': fadeIn(15.5, 16.3, 0.9),
    }, { minzoom: 15.5, layout: { 'line-cap': 'butt' } }),
    // solid lane edges, a little inside the kerb
    line(`${prefix}-edge`, ['all', motorFilter(b), cls(...MAJOR), ['!', isRamp]], {
      'line-color': p.roadMark, 'line-width': metric(0.18, 16),
      'line-gap-width': metric(['-', CARRIAGEWAY, 1.4], 16), 'line-opacity': fadeIn(16.3, 17, p.roadMarkOpacity * 0.75),
    }, { minzoom: 16.3, layout: { 'line-cap': 'butt' } }),
    // dashed centre line (two-way) / lane divider (one half of a dual carriageway)
    line(`${prefix}-centre`, ['all', motorFilter(b), cls('trunk', 'primary', 'secondary', 'tertiary'), ['!', isRamp]], {
      'line-color': p.roadMark, 'line-width': metric(0.22, 16), 'line-dasharray': [14, 22],
      'line-opacity': fadeIn(16.3, 17, p.roadMarkOpacity),
    }, { minzoom: 16.3, layout: { 'line-cap': 'butt' } }),
    // motorway: two dashed lane dividers per carriageway
    line(`${prefix}-lanes`, ['all', motorFilter(b), cls('motorway'), ['!', isRamp]], {
      'line-color': p.roadMark, 'line-width': metric(0.22, 16), 'line-dasharray': [27, 54],
      'line-gap-width': metric(['case', isOneway, 4.2, 7.4], 16), 'line-opacity': fadeIn(16, 16.8, p.roadMarkOpacity),
    }, { minzoom: 16, layout: { 'line-cap': 'butt' } }),
  ];

  const under: LayerSpecification[] = [
    // pedestrian areas (Alexanderplatz, Breitscheidplatz...) as pale paving
    { id: 'road-area', type: 'fill', source: SRC, 'source-layer': 'transportation', minzoom: 13,
      filter: ['all', isPoly, cls('path'), sub('pedestrian', 'footway', 'platform')],
      paint: { 'fill-color': p.roadPath, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0, 14, 0.9] } } as LayerSpecification,
    // tunnels: a faded ghost of the street
    line('tunnel-road', ['all', isLine, brunnel('tunnel'), cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary')], {
      'line-color': fillColor, 'line-width': roadW, 'line-opacity': 0.28, 'line-dasharray': [1.5, 0.8],
    }, { minzoom: 12 }),
    // night: warm sodium glow around the major roads (visible zoomed out; close up it hides under the asphalt)
    line('road-glow', ['all', isLine, ['!', brunnel('tunnel')], cls('motorway', 'trunk', 'primary')], {
      'line-color': p.glow,
      'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 10, 4, 13, 10, 15, 22, 17, 44],
      'line-blur': ['interpolate', ['linear'], ['zoom'], 10, 4, 14, 10, 17, 22],
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, p.glowOpacity * 0.5, 14, p.glowOpacity * 0.35, 17, p.glowOpacity * 0.25],
    }, { minzoom: 10, layout: { visibility: glowOn, 'line-cap': 'round' } }),
  ];

  const tram = line('tram-rails', ['all', isLine, cls('transit'), sub('tram'), ['!', brunnel('tunnel')]], {
    // a pair of steel rails at standard gauge (1.435 m), set into the street
    'line-color': p.tramRail, 'line-width': metric(0.16, 15), 'line-gap-width': metric(1.435, 15),
    'line-opacity': fadeIn(15, 15.8, 0.9),
  }, { minzoom: 15, layout: { 'line-cap': 'butt' } });

  const streets: LayerSpecification[] = [
    ...level('road', ['all', notBrunnel]),
    // bridges: decks (man_made=bridge areas), a soft shadow, then the streets again on top
    { id: 'bridge-area', type: 'fill', source: SRC, 'source-layer': 'transportation', minzoom: 14,
      filter: ['all', isPoly, cls('bridge')], paint: { 'fill-color': p.casing, 'fill-opacity': fadeIn(14, 15, 0.85) } } as LayerSpecification,
    line('bridge-shadow', ['all', isLine, brunnel('bridge'), cls(...MOTOR, 'path')], {
      'line-color': p.bridgeShadow, 'line-width': metric(['+', ['case', cls('path'), PATH_W, CASING_W], 3], 13.5),
      'line-blur': metric(3, 13.5), 'line-translate': [0, 3], 'line-translate-anchor': 'viewport',
      'line-opacity': fadeIn(13.5, 15, 0.35),
    }, { minzoom: 13.5 }),
    ...level('bridge', brunnel('bridge')),
    tram,
  ];

  const labels: LayerSpecification[] = [
    { id: 'label-street', type: 'symbol', source: SRC, 'source-layer': 'transportation_name', minzoom: 14.5,
      filter: ['any',
        cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary'),
        ['all', cls('minor', 'service', 'busway'), ['>=', ['zoom'], 16]],
        ['all', cls('path'), sub('pedestrian'), ['>=', ['zoom'], 17]],
      ],
      layout: {
        'text-field': ['coalesce', get('name_de'), get('name')], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 14.5, 10, 17, 12.5, 19, 15],
        'text-letter-spacing': 0.05, 'symbol-placement': 'line', 'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport',
        'symbol-spacing': ['interpolate', ['linear'], ['zoom'], 15, 320, 18, 520], 'text-max-angle': 28, 'text-padding': 6,
        'symbol-sort-key': ['-', 10, RANK],
      },
      paint: { 'text-color': p.streetInk, 'text-halo-color': p.labelHalo, 'text-halo-width': 1.5, 'text-halo-blur': 0.4 } } as LayerSpecification,
  ];

  return { under, streets, labels };
}
