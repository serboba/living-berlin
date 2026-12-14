// Far skyline: every Berlin building, generalised, as one GeoJSON fill-extrusion layer from z9.5 to z14.3, so the
// city keeps its 3D silhouette when zoomed out. OpenFreeMap's `building` layer starts at z13, but its z13 tiles are
// one merged outline per tile without any height (every building would be a flat 10 m block), so the detailed
// 'building-3d' layer now starts at z14 (real heights) and the two cross-fade between z13.9 and z14.3. Same colours and night windows as the detailed
// buildings: the layer spec comes from layers.ts (buildLayers), so applyTimeOfDay / applyFocus theme it too.
//
// Data: web/src/assets/far-buildings.bin.gz (built by tools/build-far-buildings.ts from the OpenFreeMap z13 tiles,
// © OpenStreetMap contributors, ODbL; format in shared/far-buildings.ts), bundled by Vite as a content-hashed asset.
// It is fetched once the map is idle after the first load (or straight away when the view starts zoomed out), so it
// never competes with the first paint.
import type maplibregl from 'maplibre-gl';
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import farUrl from '../assets/far-buildings.bin.gz?url';
import { decodeFar, farToGeoJSON } from '../../../shared/far-buildings.ts';

export const FAR_SRC = 'far-buildings';
export const FAR_LAYER = 'building-far';
/** Fade in from MIN, full from IN to OUT, gone at MAX (the detailed buildings fade in over OUT..DETAIL_FULL). */
export const FAR_ZOOM = { min: 9.5, in: 10.2, out: 13.9, max: 14.3, detailFull: 14.25 } as const;

type E = ExpressionSpecification;

/** Opacity ramp of the far layer, scaled by `k` (focus views ghost the city). */
export const farOpacity = (k = 1): E =>
  ['interpolate', ['linear'], ['zoom'], FAR_ZOOM.min, 0, FAR_ZOOM.in, k, FAR_ZOOM.out, k, FAR_ZOOM.max, 0] as E;

/** Zoomed out, only footprints that can show (≳ 1 px) or stand tall: below z13 the many small buildings are
 *  sub-pixel but were most of the skyline's triangles (2.4 M at z11, ~70 % of the whole frame; perf pass, Dec 2026).
 *  Thresholds in m² by tile zoom (at z11 one pixel is ~47 m, so a 2,000 m² block is ~1 px); anything ≥ 25 m tall always stays. */
const TALL = ['>=', ['get', 'render_height'], 25];
const bigger = (m2: number) => ['any', TALL, ['>=', ['get', 'area'], m2]];
export const FAR_FILTER = ['step', ['zoom'], bigger(4000), 11, bigger(2000), 12, bigger(600), 13, true] as unknown as maplibregl.FilterSpecification;

/** Empty until the data is loaded (setData); maxzoom 13 then overzoomed (geojson-vt simplifies per zoom below, and
 *  drops polygons below its tolerance, so the zoomed-out city costs far fewer triangles). */
export const farSource = (): GeoJSONSourceSpecification => ({
  type: 'geojson',
  data: { type: 'FeatureCollection', features: [] },
  maxzoom: 13,
  tolerance: 0.3,
  buffer: 32,
});

/** The layer spec; `color`/`pattern` are the detailed buildings' expressions (buildingColor / buildingPattern). */
export function farBuildingLayer(color: E, pattern?: E): LayerSpecification {
  return {
    id: FAR_LAYER, type: 'fill-extrusion', source: FAR_SRC, minzoom: FAR_ZOOM.min, maxzoom: FAR_ZOOM.max, filter: FAR_FILTER,
    paint: {
      'fill-extrusion-color': color,
      ...(pattern ? { 'fill-extrusion-pattern': pattern } : {}),
      'fill-extrusion-height': ['get', 'render_height'],
      'fill-extrusion-base': ['get', 'render_min_height'],
      'fill-extrusion-opacity': farOpacity(),
      'fill-extrusion-vertical-gradient': true,
    },
  } as LayerSpecification;
}

let data: Promise<ReturnType<typeof farToGeoJSON> | null> | null = null;

async function load(): Promise<ReturnType<typeof farToGeoJSON> | null> {
  try {
    const r = await fetch(farUrl);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    let b = new Uint8Array(await r.arrayBuffer());
    if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    return farToGeoJSON(decodeFar(b));
  } catch (e) {
    console.warn('[far-buildings] not loaded:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** The far skyline's features once loaded (the same object every time), or null before. Use this instead of
 *  `GeoJSONSource.getData()`, which copies all ~65k features back from the worker on every call. */
let loaded: ReturnType<typeof farToGeoJSON> | null = null;
export const farFeatures = () => loaded;

/** Fill the far source (after each style load) once the map is idle, or at once if the view is zoomed out. */
export function attachFarBuildings(map: maplibregl.Map): void {
  const fill = () => {
    data ??= load();
    void data.then((fc) => {
      loaded = fc;
      const src = map.getSource(FAR_SRC) as maplibregl.GeoJSONSource | undefined;
      if (fc && src) src.setData(fc as GeoJSON.FeatureCollection);
    });
  };
  const arm = () => {
    if (!map.getSource(FAR_SRC)) return; // a foreign style
    if (data || map.getZoom() < FAR_ZOOM.max) { fill(); return; }
    let done = false;
    const go = () => { if (done) return; done = true; map.off('idle', go); map.off('zoom', onZoom); fill(); };
    const onZoom = () => { if (map.getZoom() < FAR_ZOOM.max) go(); };
    map.once('idle', go);
    map.on('zoom', onZoom);
    setTimeout(go, 8000); // a never-idle (animated) map
  };
  map.on('style.load', arm);
  if (map.isStyleLoaded() || map.getSource(FAR_SRC)) arm();
}

/** Hide far-skyline extrusions lying entirely inside a lon/lat box (e.g. where another 3D model replaces the OSM
 *  buildings, like the LoD2 pilot in layers/feeds/buildings3d.ts); null shows them all again. */
export function setFarHiddenArea(map: maplibregl.Map, bbox: [number, number, number, number] | null): void {
  if (!map.getLayer(FAR_LAYER)) return;
  if (!bbox) { map.setFilter(FAR_LAYER, FAR_FILTER); return; }
  const [w, s, e, n] = bbox;
  map.setFilter(FAR_LAYER, ['all', FAR_FILTER, ['!', ['within', { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }]]] as maplibregl.FilterSpecification);
}
