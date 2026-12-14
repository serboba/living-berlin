// Dims the base map for focus views (core/focus.ts) so the moving vehicles stand out: the city recedes into a
// muted, low-contrast backdrop (ghosted buildings without lit windows, faint roads, darker water, quiet labels).
// Runs after applyTimeOfDay (on focus change, every relight and on style load) and overrides its paint values;
// back on 'all' it restores exactly what applyTimeOfDay set, rebuilt from the same theme.
import type maplibregl from 'maplibre-gl';
import type { LayerSpecification } from 'maplibre-gl';
import type { FocusId } from '../core/focus.ts';
import { appliedTheme, styleKey } from './berlinStyle.ts';
import { buildLayers } from './layers.ts';
import { FAR_LAYER, farOpacity } from './far-buildings.ts';
import { desaturate, mix, type Palette } from './palette.ts';

type Spec = LayerSpecification & { paint?: Record<string, unknown>; layout?: Record<string, unknown> };

/** Backdrop tones, blended by daylight: a dark slate night, a pale grey day. */
const NIGHT = { ground: '#0a0e16', water: '#0b1a2c', road: '#1a1f29', building: '#2a3242', ink: '#aeb4c2', halo: '#05070c' };
const DAY = { ground: '#d9dbde', water: '#a9b9c6', road: '#eceef0', building: '#f3f4f6', ink: '#4f555e', halo: '#eef0f2' };

/** Extra per-layer paint/visibility for the focused city, on top of the dimmed palette. */
function overrides(daylight: number): Record<string, Record<string, unknown>> {
  return {
    'building-3d': { 'fill-extrusion-opacity': 0.4 + 0.1 * daylight, 'fill-extrusion-vertical-gradient': false },
    [FAR_LAYER]: { 'fill-extrusion-opacity': farOpacity(0.4 + 0.1 * daylight), 'fill-extrusion-vertical-gradient': false },
    'building-roof': { visibility: 'none' },
    'building-ao': { visibility: 'none' },
    'road-glow': { visibility: 'none' },
    'road-lamp': { visibility: 'none' },
    'bridge-lamp': { visibility: 'none' },
    'rail': { 'line-opacity': 0.25 },
    'rail-ties': { 'line-opacity': 0 },
    'water-edge': { 'line-opacity': 0.3 },
    'label-street': { 'text-opacity': 0 },
    'label-quarter': { 'text-opacity': 0.35 },
    'label-river': { 'text-opacity': 0.45 },
    'label-water-point': { 'text-opacity': 0.45 },
    'label-water-line': { 'text-opacity': 0.45 },
    'label-district': { 'text-opacity': ['interpolate', ['linear'], ['zoom'], 10.5, 0.6, 14.5, 0.6, 15.5, 0] },
    'label-city': { 'text-opacity': 0.75 },
  };
}

/** The theme palette, muted toward the backdrop tones. */
export function focusPalette(p: Palette, daylight: number): Palette {
  const tone = Object.fromEntries(Object.entries(NIGHT).map(([k, v]) => [k, mix(v, DAY[k as keyof typeof DAY], daylight)])) as typeof NIGHT;
  const mute = (c: string, toward: string, k: number) => mix(desaturate(c, 0.85), toward, k);
  const ground = (c: string) => mute(c, tone.ground, 0.75);
  const road = (c: string) => mute(c, tone.road, 0.7);
  const bld = (c: string) => mute(c, tone.building, 0.8);
  return {
    ...p,
    land: ground(p.land), landRes: ground(p.landRes), landInd: ground(p.landInd), landCom: ground(p.landCom),
    park: ground(p.park), grass: ground(p.grass), wood: ground(p.wood), cemetery: ground(p.cemetery),
    farmland: ground(p.farmland), sand: ground(p.sand), pitch: ground(p.pitch),
    water: mute(p.water, tone.water, 0.6), waterEdge: mute(p.waterEdge, tone.water, 0.5), waterway: mute(p.waterway, tone.water, 0.6),
    roadMotor: road(p.roadMotor), roadMajor: road(p.roadMajor), roadSecondary: road(p.roadSecondary),
    roadMinor: mute(p.roadMinor, tone.ground, 0.8), roadPath: mute(p.roadPath, tone.ground, 0.85),
    roadLowMajor: road(p.roadLowMajor), roadLowMinor: mute(p.roadLowMinor, tone.ground, 0.8), roadCycle: mute(p.roadCycle, tone.ground, 0.85),
    casing: mute(p.casing, tone.ground, 0.85), casingMotor: tone.ground, casingLow: tone.ground, kerb: mute(p.kerb, tone.ground, 0.85),
    roadMark: tone.road, roadMarkOpacity: p.roadMarkOpacity * 0.25, tramRail: road(p.tramRail), bridgeShadow: tone.ground,
    glowOpacity: 0, rail: road(p.rail),
    bLow: p.bLow.map(bld), bMid: p.bMid.map(bld), bTall: p.bTall.map(bld), bLit: p.bLit.map(bld), litMix: 0, windows: 0, roof: bld(p.roof),
    labelInk: tone.ink, districtInk: tone.ink, streetInk: tone.ink, waterInk: mute(p.waterInk, tone.ink, 0.5), labelHalo: tone.halo,
  };
}

/** Styles (per map) currently showing the focused look, so 'all' only restores what was changed. */
const focused = new WeakSet<object>();
let lastFocus: FocusId = 'all';

/** Gently bring the camera to an overview that suits the view, only when it is far off (very close or far out). */
function easeCamera(map: maplibregl.Map, f: FocusId) {
  const [zMin, zMax, zTo] = f === 'bikes' ? [12.6, 15.5, 13.6] : [11.2, 13.2, 12.6];
  const z = map.getZoom();
  const zoom = z < zMin || z > zMax ? zTo : z;
  const pitch = Math.min(map.getPitch(), 50);
  if (zoom !== z || pitch !== map.getPitch()) map.easeTo({ zoom, pitch, duration: 1200 });
}

export function applyFocus(map: maplibregl.Map, f: FocusId): void {
  if (f !== lastFocus && f !== 'all') easeCamera(map, f);
  lastFocus = f;
  const t = appliedTheme(map);
  if (!t) return;
  const key = styleKey(map);
  if (f === 'all' && !focused.has(key)) return;

  const windows = t.palette.windows > 0.5;
  const base = buildLayers(t.palette, windows) as Spec[];
  const target = f === 'all' ? base : (buildLayers(focusPalette(t.palette, t.daylight), false) as Spec[]);
  const extra = overrides(t.daylight);
  for (let i = 0; i < target.length; i++) {
    const { id, paint: tp = {}, layout } = target[i];
    if (!map.getLayer(id)) continue;
    // every property the focus may touch, unset on restore when the theme does not set it (e.g. text-opacity);
    // the night windows pattern is dropped in focus and comes back with the theme's building paint
    const paint: Record<string, unknown> = Object.fromEntries(Object.keys(extra[id] ?? {}).map((k) => [k, undefined]));
    if (id === 'building-3d' || id === FAR_LAYER) paint['fill-extrusion-pattern'] = undefined;
    Object.assign(paint, tp, f === 'all' ? {} : extra[id]);
    const vis = paint.visibility ?? layout?.visibility;
    delete paint.visibility;
    for (const [prop, value] of Object.entries(paint)) map.setPaintProperty(id, prop, value, { validate: false });
    if (vis) map.setLayoutProperty(id, 'visibility', vis);
  }
  if (f === 'all') focused.delete(key);
  else focused.add(key);
}
