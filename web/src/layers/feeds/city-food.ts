// Food & drink, open now: ~16k restaurants, cafés, bars, Döner shops, bakeries, ice cream parlours, Spätis and beer
// gardens from OpenStreetMap (/api/feeds/osm-food, daily snapshot). "Open now" is re-evaluated every minute from the
// server's open intervals (OSM opening_hours, evaluated with the opening_hours package on the server).
// Look: the city's evening lights. At city scale open places are an additive warm haze; closer in every open place is
// a bright point in its category colour, closed ones are dim embers, places about to close pulse softly, and at street
// level the open ones carry their names. By day the same points draw with normal blending so they read on a light map.
import { ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { overlayBeforeId } from '../../map/style.ts';
import { ADDITIVE_ON_TOP as ADDITIVE, ON_TOP as NO_DEPTH, FONT, registerLabels, requestLabels, fmtInt, hex, isDark, poller, smooth, stateAt, statusText, todayText, type Api, type Hours, type OpenState, type RGB, type RGBA } from './_city.ts';

/** [lon, lat, category index, name, opening-hours index (-1 = none), cuisine, OSM id] */
type Place = [number, number, number, string, number, string, string];
interface FoodData { osmBase: string | null; fetchedAt: number; source: string; categories: string[]; places: Place[]; oh: string[]; hours: Hours }

// The payload (~0.5 MB gzipped) changes once a day; open/closed is evaluated locally from it every minute.
const POLL_MS = 30 * 60_000;
const HEAT = 'food-heat';
const SOON_MS = 30 * 60_000;

const CATS: Record<string, { label: string; plural: string; color: RGB }> = {
  restaurant: { label: 'Restaurant', plural: 'Restaurants', color: [255, 176, 64] },
  cafe: { label: 'Café', plural: 'Cafés', color: [236, 160, 112] },
  bar: { label: 'Bar / pub', plural: 'Bars & pubs', color: [214, 110, 255] },
  doner: { label: 'Döner', plural: 'Döner', color: [255, 82, 72] },
  fast_food: { label: 'Fast food', plural: 'Fast food', color: [255, 128, 48] },
  bakery: { label: 'Bakery', plural: 'Bakeries', color: [255, 214, 90] },
  ice_cream: { label: 'Ice cream', plural: 'Ice cream', color: [255, 140, 200] },
  spaeti: { label: 'Späti', plural: 'Spätis', color: [84, 226, 150] },
  biergarten: { label: 'Beer garden', plural: 'Beer gardens', color: [196, 232, 90] },
};
const FALLBACK = { label: 'Place', plural: 'Places', color: [255, 190, 120] as RGB };

// Status codes per place, recomputed every minute.
const S_NONE = 0, S_UNKNOWN = 1, S_CLOSED = 2, S_OPEN = 3, S_SOON = 4;

const lift = (c: RGB, k: number): RGB => [c[0] + (255 - c[0]) * k, c[1] + (255 - c[1]) * k, c[2] + (255 - c[2]) * k];
const dim = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const deepen = (c: RGB): RGB => [c[0] * 0.82, c[1] * 0.72, c[2] * 0.7];

export default function createFoodLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api<FoodData> | null = null;
  let data: FoodData | null = null;
  let cat: { label: string; plural: string; color: RGB }[] = [];
  let status = new Uint8Array(0);
  let openList: Place[] = [];
  let restList: Place[] = []; // closed, unknown and no-hours places
  let soonList: Place[] = [];
  let labelList: Place[] = [];
  let labelCands: Place[] = [];
  let byKey = new Map<string, Place>();
  let evalMinute = -1;
  let version = 0;
  let selected: string | null = null;
  let counts = { open: 0, soon: 0, closed: 0, known: 0, perCat: [] as number[] };
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading places…' };

  const key = (p: Place) => p[6];
  let heatDark: boolean | null = null;

  // City-scale glow of open places: a MapLibre heatmap (smooth density), drawn under the 3D buildings.
  function heatData(): GeoJSON.FeatureCollection {
    return { type: 'FeatureCollection', features: openList.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[0], p[1]] } })) };
  }
  function setHeat(m: maplibregl.Map) {
    (m.getSource(HEAT) as maplibregl.GeoJSONSource | undefined)?.setData(heatData());
  }
  function heatColor(dark: boolean): any {
    return dark
      ? ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(255,120,30,0)', 0.06, 'rgba(255,110,30,0.08)', 0.25, 'rgba(255,130,40,0.22)', 0.5, 'rgba(255,155,60,0.34)', 0.75, 'rgba(255,185,95,0.44)', 1, 'rgba(255,215,150,0.54)']
      : ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(230,110,20,0)', 0.08, 'rgba(230,110,20,0.07)', 0.3, 'rgba(232,120,30,0.18)', 0.6, 'rgba(236,130,40,0.28)', 1, 'rgba(240,150,60,0.38)'];
  }
  function styleHeat() {
    if (map?.getLayer(HEAT)) map.setPaintProperty(HEAT, 'heatmap-color', heatColor(heatDark ?? true));
  }
  function ensureHeat(m: maplibregl.Map) {
    try {
      if (!m.getSource(HEAT)) m.addSource(HEAT, { type: 'geojson', data: heatData() });
      if (!m.getLayer(HEAT)) {
        m.addLayer({
          id: HEAT, type: 'heatmap', source: HEAT, maxzoom: 16,
          paint: {
            'heatmap-weight': 1,
            'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.45, 12, 0.75, 14, 1.2],
            'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], 9, 5, 11, 10, 13, 22, 15, 48],
            'heatmap-color': heatColor(heatDark ?? isDark()),
            'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.95, 13.5, 0.7, 15.5, 0],
          },
          layout: { visibility: ctrl.visible ? 'visible' : 'none' },
        }, overlayBeforeId(m));
      }
    } catch (e) { console.warn('food heatmap: style not ready', e); }
  }
  const catOf = (p: Place) => cat[p[2]] ?? FALLBACK;
  const placeState = (p: Place, now: number): OpenState => (data ? stateAt(p[4] >= 0 ? data.hours.iv[p[4]] : null, data.hours, now, p[4] >= 0) : { status: 'none', next: null, approx: false });

  function onData(r: Api<FoodData>) {
    api = r;
    if (r.data && r.data !== data && (r.data.hours.day !== data?.hours.day || r.data.osmBase !== data?.osmBase || r.data.places.length !== data?.places.length || !data)) {
      data = r.data;
      cat = data.categories.map((c) => CATS[c] ?? FALLBACK);
      byKey = new Map(data.places.map((p) => [key(p), p]));
      evalMinute = -1;
    }
    evaluate(Date.now());
  }

  /** Re-evaluate open/closed for every place (once a minute). */
  function evaluate(now: number) {
    if (!data) { updateMeta(); return; }
    const minute = Math.floor(now / 60_000);
    if (minute === evalMinute) return;
    evalMinute = minute;
    const n = data.places.length;
    if (status.length !== n) status = new Uint8Array(n);
    const open: Place[] = [], rest: Place[] = [], soon: Place[] = [];
    const perCat = new Array(cat.length).fill(0);
    let closed = 0, known = 0;
    // evaluate each distinct opening_hours value once
    const memo = new Map<number, OpenState>();
    for (let i = 0; i < n; i++) {
      const p = data.places[i];
      let s: OpenState;
      if (p[4] < 0) s = { status: 'none', next: null, approx: false };
      else { s = memo.get(p[4]) ?? placeState(p, now); memo.set(p[4], s); }
      let code = S_NONE;
      if (s.status === 'open') { code = s.next !== null && s.next - now <= SOON_MS ? S_SOON : S_OPEN; open.push(p); perCat[p[2]]++; if (code === S_SOON) soon.push(p); known++; }
      else if (s.status === 'closed') { code = S_CLOSED; rest.push(p); closed++; known++; }
      else { code = s.status === 'unknown' ? S_UNKNOWN : S_NONE; rest.push(p); }
      status[i] = code;
    }
    openList = open;
    restList = rest;
    soonList = soon;
    counts = { open: open.length, soon: soon.length, closed, known, perCat };
    version++;
    refreshLabels();
    if (map) setHeat(map);
    updateMeta();
  }

  function updateMeta() {
    if (!data) {
      meta = { updated: api?.updated ?? null, stale: true, error: api?.error ?? null, summary: api?.error ? 'Places unavailable' : 'Loading places…' };
      return;
    }
    const legend = cat.map((c, i) => ({ color: hex(c.color), label: c.plural, count: counts.perCat[i] ?? 0 }));
    meta = {
      updated: api?.updated ?? null,
      stale: !!api?.stale,
      error: api?.error ?? null,
      summary: `${fmtInt(counts.open)} places open now`,
      stats: { 'Open now': counts.open, 'Closing soon': counts.soon, Closed: counts.closed },
      legend: legend.sort((a, b) => (b.count ?? 0) - (a.count ?? 0)),
    };
  }

  /** Named open places inside the viewport are label candidates at street level (decluttered with the other layers). */
  function refreshLabels() {
    if (!map || map.getZoom() < 15.6) { labelCands = []; if (labelList.length) labelList = []; return; }
    const b = map.getBounds();
    const out: Place[] = [];
    for (const p of openList) {
      if (!p[3] || !b.contains([p[0], p[1]])) continue;
      out.push(p);
      if (out.length >= 400) break;
    }
    labelCands = out;
    requestLabels();
  }

  const ctrl: LayerController = {
    id: 'food',
    label: 'Food & drink',
    color: '#ffb040',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      ensureHeat(m);
      poller<FoodData>('/api/feeds/osm-food', POLL_MS, onData);
      setInterval(() => evaluate(Date.now()), 15_000);
      m.on('moveend', refreshLabels);
      registerLabels(m, {
        id: 'food', order: 2,
        candidates: () => (ctrl.visible ? labelCands.map((p) => ({ key: key(p), lon: p[0], lat: p[1], z: 0, text: p[3], size: 11.5 })) : []),
        onResult: (keys) => { labelList = labelCands.filter((p) => keys.has(key(p))); },
      });
    },
    setVisible(v) {
      ctrl.visible = v;
      requestLabels();
      if (map?.getLayer(HEAT)) map.setLayoutProperty(HEAT, 'visibility', v ? 'visible' : 'none');
    },
    onStyleLoad(m) { map = m; ensureHeat(m); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!data || !ctrl.visible || !map) return [];
      evaluate(nowMs);
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const near = smooth((z - 12.6) / 1.6); // 0 at city scale → 1 at neighbourhood scale
      const street = smooth((z - 13.8) / 1.2);
      const layers: Layer[] = [];

      // 1. (city scale) the MapLibre heatmap 'food-heat' under the buildings; keep its palette in step with day/night
      if (dark !== heatDark) { heatDark = dark; styleHeat(); }
      // 2. closed embers / unknown hours (neighbourhood scale and closer)
      if (street > 0.01) {
        layers.push(new ScatterplotLayer<Place>({
          id: 'food-closed', data: restList,
          getPosition: (p) => [p[0], p[1]],
          getRadius: 2.6, radiusUnits: 'meters', radiusMinPixels: 1.2, radiusMaxPixels: 4,
          getFillColor: (p) => {
            const c = catOf(p).color;
            const closed = p[4] >= 0;
            return dark ? [...dim(c, closed ? 0.5 : 0.32), closed ? 150 : 90] as RGBA : [...deepen(c), closed ? 120 : 70] as RGBA;
          },
          stroked: !dark, getLineColor: [255, 255, 255, 160], lineWidthMinPixels: 0.5,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 140],
          opacity: street,
          parameters: NO_DEPTH,
          updateTriggers: { getFillColor: [version, dark] },
        }));
      }
      // 3. open places: bright points (tiny sparks at city scale)
      layers.push(new ScatterplotLayer<Place>({
        id: 'food-open', data: openList,
        getPosition: (p) => [p[0], p[1]],
        getRadius: 3.4, radiusUnits: 'meters', radiusMinPixels: 0.9 + 0.9 * near + 0.9 * street, radiusMaxPixels: 7,
        getFillColor: (p) => {
          const c = catOf(p).color;
          return key(p) === selected ? [255, 255, 255, 255] : (dark ? [...lift(c, 0.28), 255] : [...deepen(c), 240]) as RGBA;
        },
        stroked: !dark, getLineColor: [255, 255, 255, 220], lineWidthMinPixels: 0.6,
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 200],
        opacity: 0.55 + 0.45 * near,
        parameters: dark ? (ADDITIVE as any) : NO_DEPTH,
        updateTriggers: { getFillColor: [version, dark, selected] },
      }));
      // 3b. a soft halo around each open place when close in
      if (street > 0.01) {
        layers.push(new ScatterplotLayer<Place>({
          id: 'food-open-halo', data: openList,
          getPosition: (p) => [p[0], p[1]],
          getRadius: 11, radiusUnits: 'meters', radiusMinPixels: 3, radiusMaxPixels: 22,
          getFillColor: (p) => [...catOf(p).color, dark ? 36 : 30] as RGBA,
          opacity: street,
          parameters: blend,
          updateTriggers: { getFillColor: [version, dark] },
        }));
      }
      // 4. closing within 30 minutes: a slow breathing ring (layer-level animation, no attribute rebuild)
      if (soonList.length && near > 0.05) {
        const ph = (nowMs % 2600) / 2600;
        const breathe = 0.5 - 0.5 * Math.cos(ph * Math.PI * 2);
        layers.push(new ScatterplotLayer<Place>({
          id: 'food-soon', data: soonList,
          getPosition: (p) => [p[0], p[1]],
          getRadius: 9, radiusUnits: 'meters', radiusMinPixels: 3.5, radiusMaxPixels: 16,
          radiusScale: 0.8 + 0.7 * breathe,
          filled: false, stroked: true,
          getLineColor: (p) => [...(dark ? lift(catOf(p).color, 0.3) : deepen(catOf(p).color)), 255] as RGBA,
          lineWidthUnits: 'pixels', getLineWidth: 1.2,
          opacity: near * (0.85 - 0.6 * breathe),
          parameters: blend,
          updateTriggers: { getLineColor: [version, dark] },
        }));
      }
      // 5. selection ring
      const sel = selected ? byKey.get(selected) : undefined;
      if (sel) {
        layers.push(new ScatterplotLayer<Place>({
          id: 'food-selected', data: [sel],
          getPosition: (p) => [p[0], p[1]],
          getRadius: 14, radiusUnits: 'meters', radiusMinPixels: 9,
          filled: false, stroked: true, getLineColor: dark ? [255, 255, 255, 235] : [30, 30, 40, 230], lineWidthMinPixels: 2,
          parameters: NO_DEPTH,
          updateTriggers: { getLineColor: dark },
        }));
      }
      // 6. names of open places at street level
      const labelA = smooth((z - 15.6) / 0.8);
      if (labelA > 0.01 && labelList.length) {
        layers.push(new TextLayer<Place>({
          id: 'food-labels', data: labelList,
          getPosition: (p) => [p[0], p[1]],
          getText: (p) => p[3],
          getSize: 11.5, sizeUnits: 'pixels',
          getPixelOffset: [0, -11],
          getColor: (p) => (dark ? [...lift(catOf(p).color, 0.55), 235] : [...deepen(catOf(p).color).map((v) => v * 0.7), 255]) as RGBA,
          fontFamily: FONT, fontWeight: 600, characterSet: 'auto',
          outlineWidth: 2, outlineColor: dark ? [10, 12, 20, 220] : [255, 255, 255, 230],
          fontSettings: { sdf: true, buffer: 4 },
          billboard: true,
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          opacity: labelA,
          parameters: NO_DEPTH,
          updateTriggers: { getColor: [version, dark] },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if ((id !== 'food-open' && id !== 'food-closed') || !info.object || !data) return null;
      const p = info.object as Place;
      const k = key(p);
      const c = catOf(p);
      const d = data;
      const hoursIv = () => (p[4] >= 0 ? d.hours.iv[p[4]] : null);
      return {
        kind: 'other',
        key: k,
        title: p[3] || c.label,
        get subtitle() { return statusText(placeState(p, Date.now()), Date.now()); },
        color: hex(c.color),
        basis: 'scheduled', // open/closed comes from the listed opening hours
        get fields() {
          const now = Date.now();
          const rows: [string, string][] = [['Category', c.label]];
          if (p[5]) rows.push(['Cuisine', p[5]]);
          const today = todayText(hoursIv(), d.hours, now);
          if (today) rows.push(['Today', today]);
          if (p[4] >= 0) rows.push(['Opening hours', d.oh[p[4]]]);
          const osmType = { n: 'node', w: 'way', r: 'relation' }[p[6][0]] ?? 'node';
          rows.push(['OpenStreetMap', `https://www.openstreetmap.org/${osmType}/${p[6].slice(1)}`]);
          rows.push(['Source', `© OpenStreetMap contributors (ODbL), data as of ${d.osmBase ? d.osmBase.slice(0, 10) : '–'}`]);
          return rows;
        },
        position: () => { const cur = byKey.get(k); return cur ? [cur[0], cur[1]] : null; },
      };
    },
    setSelected(k) { selected = k; },
    // "Near me" card: nearest places open now (by their opening_hours); if none within 600 m, the nearest of any
    nearby(lon, lat, limit) {
      if (!data) return [];
      const now = Date.now();
      evaluate(now);
      const d = (x: number, y: number) => Math.round(Math.hypot((x - lon) * 67_800, (y - lat) * 111_320));
      const near = (list: Place[]) => list.filter((p) => p[3]).map((p) => ({ p, m: d(p[0], p[1]) })).sort((a, b) => a.m - b.m).slice(0, limit);
      let hits = near(openList);
      if (!hits.length || hits[0].m > 600) hits = near(data.places);
      return hits.map(({ p, m }) => ({
        key: key(p), title: p[3], detail: `${catOf(p).label}${p[5] ? ` · ${p[5]}` : ''} · ${statusText(placeState(p, now), now)}`,
        lon: p[0], lat: p[1], dist: m, color: hex(catOf(p).color), select: () => ctrl.select!({ layer: { id: 'food-open' }, object: p } as unknown as PickingInfo),
      }));
    },
  };
  return ctrl;
}

