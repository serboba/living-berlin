// Bike share: nextbike Berlin (GBFS, served by /api/bikes).
// City scale: a soft MapLibre heatmap glow of available bikes. Close up (zoom ≳ 13.5): stations as small extruded
// columns (height ∝ bikes available, colour = availability) plus free-floating bikes as tiny dots. The two crossfade
// over one zoom level.
import { ColumnLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import { getJSON, type LayerController, type LayerMeta, type Selection } from '../core/types.ts';
import { overlayBeforeId } from '../map/style.ts';
import type { FocusId } from '../core/focus.ts';

/** [lon, lat, bikesAvailable, docksAvailable, capacity, name] */
type Station = [number, number, number, number, number, string];
interface BikeData {
  stations: Station[];
  free: [number, number][];
  totals: { stations: number; bikesAtStations: number; freeBikes: number };
  lastUpdated: number;
}
interface ApiBikes { updated: number | null; stale: boolean; error: string | null; data: BikeData | null }

const POLL_MS = 60_000;
const SRC = 'bikes-heat';
const HEAT = 'bikes-heat';
/** Zoom range of the crossfade between the city glow and the 3D stations. */
const FADE_FROM = 12.9;
const FADE_TO = 13.9;

// Availability colours: readable on light and dark bases (mid luminance, saturated).
const C_GOOD: [number, number, number] = [22, 196, 140];
const C_LOW: [number, number, number] = [245, 166, 35];
const C_EMPTY: [number, number, number] = [235, 77, 90];
const C_FREE: [number, number, number] = [80, 220, 190];
const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');

function stationColor(s: Station): [number, number, number] {
  return s[2] === 0 ? C_EMPTY : s[2] <= 2 ? C_LOW : C_GOOD;
}
const stationKey = (s: Station) => `${s[5]}@${s[0].toFixed(5)},${s[1].toFixed(5)}`;
const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

function heatGeoJSON(d: BikeData | null): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const s of d?.stations ?? []) {
    if (s[2] > 0) features.push({ type: 'Feature', properties: { w: s[2] }, geometry: { type: 'Point', coordinates: [s[0], s[1]] } });
  }
  for (const b of d?.free ?? []) features.push({ type: 'Feature', properties: { w: 1 }, geometry: { type: 'Point', coordinates: b } });
  return { type: 'FeatureCollection', features };
}

export function createBikesLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let data: BikeData | null = null;
  let byKey = new Map<string, Station>();
  let selected: string | null = null;
  /** Bikes focus view: every station as a bold dot at any zoom, drawn above the (dimmed) buildings. */
  let focused = false;
  const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;
  const heatVisible = () => ctrl.visible && !focused;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading bikes…' };

  function ensureHeat(m: maplibregl.Map) {
    try { addHeat(m); } catch (e) { console.warn('bikes heatmap: style not ready', e); }
  }

  function addHeat(m: maplibregl.Map) {
    const src = m.getSource(SRC) as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData(heatGeoJSON(data));
    else m.addSource(SRC, { type: 'geojson', data: heatGeoJSON(data) });
    if (!m.getLayer(HEAT)) {
      m.addLayer({
        id: HEAT,
        type: 'heatmap',
        source: SRC,
        maxzoom: FADE_TO + 0.5,
        paint: {
          'heatmap-weight': ['interpolate', ['linear'], ['get', 'w'], 0, 0, 12, 1],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 11, 1.3, 13, 1.9],
          'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], 9, 8, 11, 16, 13, 34, 14, 52],
          'heatmap-color': [
            'interpolate', ['linear'], ['heatmap-density'],
            0, 'rgba(22,196,140,0)',
            0.08, 'rgba(22,196,140,0.14)',
            0.3, 'rgba(34,205,155,0.34)',
            0.55, 'rgba(80,222,180,0.50)',
            0.8, 'rgba(140,236,200,0.58)',
            1, 'rgba(195,250,228,0.66)',
          ],
          'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], FADE_FROM, 0.9, FADE_TO, 0],
        },
        layout: { visibility: heatVisible() ? 'visible' : 'none' },
      }, overlayBeforeId(m));
    }
  }

  async function poll() {
    try {
      const r = await getJSON<ApiBikes>('/api/bikes');
      if (r.data) {
        data = r.data;
        byKey = new Map(data.stations.map((s) => [stationKey(s), s]));
        if (map) ensureHeat(map);
      }
      const st = data?.stations ?? [];
      const empty = st.filter((s) => s[2] === 0).length;
      const low = st.filter((s) => s[2] > 0 && s[2] <= 2).length;
      const total = data ? data.totals.bikesAtStations + data.totals.freeBikes : 0;
      meta = {
        updated: r.updated,
        stale: r.stale,
        error: r.error,
        summary: data ? `${total.toLocaleString('en')} bikes · ${st.length.toLocaleString('en')} stations` : (r.error ? 'Bikes unavailable' : 'No bike data'),
        stats: data ? { Bikes: total, Stations: st.length, Empty: empty } : undefined,
        legend: data
          ? [
              { color: hex(C_GOOD), label: '3+ bikes', count: st.length - empty - low },
              { color: hex(C_LOW), label: '1–2 bikes', count: low },
              { color: hex(C_EMPTY), label: 'Empty', count: empty },
              { color: hex(C_FREE), label: 'Free-floating', count: data.totals.freeBikes },
            ]
          : undefined,
      };
    } catch (e) {
      meta = { ...meta, stale: true, error: String(e) };
    }
  }

  /** Focus view: stations as availability-coloured dots with a dark rim (columns fade in close up), free bikes as bright specks. */
  function focusLayers(d: BikeData, a: number): Layer[] {
    const layers: Layer[] = [
      new ScatterplotLayer<[number, number]>({
        id: 'bike-free', data: d.free, getPosition: (b) => b,
        getRadius: 4, radiusUnits: 'meters', radiusMinPixels: 2.6, radiusMaxPixels: 6,
        getFillColor: [...C_FREE, 255], stroked: true, getLineColor: [5, 25, 22, 200], lineWidthMinPixels: 0.8,
        parameters: ON_TOP,
      }),
      new ScatterplotLayer<Station>({
        id: 'bike-focus-halo', data: d.stations, getPosition: (s) => [s[0], s[1]],
        getRadius: 26, radiusUnits: 'meters', radiusMinPixels: 9, radiusMaxPixels: 40,
        getFillColor: (s) => [...stationColor(s), 55],
        parameters: ON_TOP,
      }),
      new ScatterplotLayer<Station>({
        id: 'bike-focus-stations', data: d.stations, getPosition: (s) => [s[0], s[1]],
        getRadius: 9, radiusUnits: 'meters', radiusMinPixels: 4.5, radiusMaxPixels: 14,
        getFillColor: (s) => [...stationColor(s), 255],
        stroked: true, getLineColor: (s) => (stationKey(s) === selected ? [255, 255, 255, 255] : [8, 14, 20, 220]),
        getLineWidth: (s) => (stationKey(s) === selected ? 2.5 : 1.2), lineWidthUnits: 'pixels',
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 110],
        opacity: 1 - 0.85 * a,
        updateTriggers: { getLineColor: selected, getLineWidth: selected },
        parameters: ON_TOP,
      }),
    ];
    return layers;
  }

  const ctrl: LayerController = {
    id: 'bikes',
    label: 'Bike share',
    visible: false,
    start(m) {
      map = m;
      ensureHeat(m);
      void poll();
      setInterval(poll, POLL_MS);
    },
    onStyleLoad(m) {
      map = m;
      ensureHeat(m);
    },
    setVisible(v) {
      ctrl.visible = v;
      if (map?.getLayer(HEAT)) map.setLayoutProperty(HEAT, 'visibility', heatVisible() ? 'visible' : 'none');
    },
    setFocus(f: FocusId) {
      focused = f === 'bikes';
      ctrl.setVisible(ctrl.visible);
    },
    meta: () => meta,
    deckLayers() {
      if (!data || !ctrl.visible || !map) return [];
      const zoom = map.getZoom();
      const a = smooth((zoom - FADE_FROM) / (FADE_TO - FADE_FROM));
      const layers: Layer[] = focused ? focusLayers(data, a) : [];
      if (a <= 0.001) return layers;
      if (!focused) layers.push(
        new ScatterplotLayer<[number, number]>({
          id: 'bike-free',
          data: data.free,
          getPosition: (d) => d,
          getRadius: 3,
          radiusUnits: 'meters',
          radiusMinPixels: 2,
          radiusMaxPixels: 5,
          getFillColor: [...C_FREE, 230],
          stroked: true,
          getLineColor: [10, 40, 35, 160],
          lineWidthMinPixels: 0.6,
          opacity: a,
          parameters: { depthWriteEnabled: false },
        }),
        // soft halo on the ground under each station
        new ScatterplotLayer<Station>({
          id: 'bike-halo',
          data: data.stations,
          getPosition: (s) => [s[0], s[1]],
          getRadius: 18,
          radiusUnits: 'meters',
          radiusMinPixels: 3,
          getFillColor: (s) => [...stationColor(s), 70],
          opacity: a,
          parameters: { depthWriteEnabled: false },
        }),
      );
      layers.push(
        new ColumnLayer<Station>({
          id: 'bike-stations',
          data: data.stations,
          diskResolution: 12,
          radius: 8,
          extruded: true,
          getPosition: (s) => [s[0], s[1]],
          getElevation: (s) => 3 + Math.min(s[2], 30) * 3.5,
          getFillColor: (s) => {
            const c = stationColor(s);
            return stationKey(s) === selected ? [Math.min(255, c[0] + 60), Math.min(255, c[1] + 60), Math.min(255, c[2] + 60), 255] : [...c, 245];
          },
          material: { ambient: 0.55, diffuse: 0.6, shininess: 24, specularColor: [255, 255, 255] },
          pickable: true,
          autoHighlight: true,
          highlightColor: [255, 255, 255, 90],
          opacity: a,
          updateTriggers: { getFillColor: selected },
        }),
      );
      const sel = selected ? byKey.get(selected) : null;
      if (sel) {
        layers.push(new ScatterplotLayer<Station>({
          id: 'bike-selected',
          data: [sel],
          getPosition: (s) => [s[0], s[1]],
          getRadius: 16,
          radiusUnits: 'meters',
          radiusMinPixels: 8,
          filled: false,
          stroked: true,
          getLineColor: [255, 255, 255, 230],
          lineWidthMinPixels: 2,
          opacity: a,
          parameters: { depthWriteEnabled: false },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if ((id !== 'bike-stations' && id !== 'bike-focus-stations') || !info.object) return null;
      const s = info.object as Station;
      const key = stationKey(s);
      const [lon, lat, , , , name] = s;
      // live values: the card stays open across polls (every 60 s)
      const cur = () => byKey.get(key) ?? s;
      return {
        kind: 'bikeStation',
        key,
        title: name || 'nextbike station',
        get subtitle() { const b = cur()[2]; return `nextbike · ${b === 0 ? 'empty' : `${b} bike${b === 1 ? '' : 's'} available`}`; },
        get color() { return hex(stationColor(cur())); },
        basis: 'observed',
        get asOf() { return meta.updated; },
        get fields(): [string, string][] {
          const [, , bikes, docks, capacity] = cur();
          return [
            ['Bikes available', String(bikes)],
            ['Free docks', String(docks)],
            ['Capacity', capacity ? String(capacity) : '–'],
          ];
        },
        position: () => {
          const cur = byKey.get(key);
          return cur ? [cur[0], cur[1]] : data ? null : [lon, lat];
        },
      };
    },
    setSelected(key) { selected = key; },
    // "Near me" card: nearest stations with a bike, and free-floating bikes, from the last poll (no extra fetch)
    nearby(lon, lat, limit) {
      if (!data) return [];
      const d = (x: number, y: number) => Math.round(Math.hypot((x - lon) * 67_800, (y - lat) * 111_320));
      const st = data.stations.filter((s) => s[2] > 0).map((s) => ({ s, m: d(s[0], s[1]) })).sort((a, b) => a.m - b.m).slice(0, limit);
      const fr = data.free.map((b) => ({ b, m: d(b[0], b[1]) })).sort((a, b) => a.m - b.m).slice(0, 1);
      return [
        ...st.map(({ s, m }) => ({ key: stationKey(s), title: s[5] || 'nextbike station', detail: `nextbike · ${s[2]} bike${s[2] === 1 ? '' : 's'} · ${s[3]} free docks`, lon: s[0], lat: s[1], dist: m, color: hex(stationColor(s)), select: () => ctrl.select!({ layer: { id: 'bike-stations' }, object: s } as unknown as PickingInfo) })),
        ...fr.map(({ b, m }) => ({ key: `nb-free:${b[0]},${b[1]}`, title: 'nextbike (free-floating)', detail: 'Bike parked outside a station', lon: b[0], lat: b[1], dist: m, color: hex(C_FREE),
          select: (): Selection => ({ kind: 'other', key: `nb-free:${b[0]},${b[1]}`, title: 'nextbike', subtitle: 'Free-floating bike', color: hex(C_FREE), basis: 'observed', asOf: meta.updated, fields: [['Source', 'nextbike Berlin GBFS (CC0 1.0)']], position: () => [b[0], b[1]] }) })),
      ].sort((a, b) => a.dist - b.dist).slice(0, limit);
    },
  };
  return ctrl;
}
