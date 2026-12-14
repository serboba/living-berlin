// E-scooters & bikes from public GBFS feeds (server/src/feeds/sharing.ts):
//   /api/feeds/dott-scooters  Dott e-scooters (CC BY 4.0), ~5,000 in Berlin, refreshed every 5 min (feed ttl)
//   /api/feeds/callabike      Call a Bike stations + free bikes in Berlin (DB Connect via MobiData BW, dl-de/by-2.0)
//   /api/feeds/dott-zones     Dott parking geofences (no parking / hubs only), fetched lazily once zoomed in
//
// City scale: a soft blue-violet density glow of scooters (MapLibre heatmap). Close up: every scooter as a tiny dot coloured by battery, Call a Bike
// stations as small DB-red columns, and the no-parking zones as faint red floors (zoom ≥ 14); zones where scooters
// may only be parked at a hub get a faint amber outline. (Dott allows riding through all of them.)
// GBFS 2.x vehicle ids rotate after each rental, so scooters are a snapshot, not trackable vehicles.
import type { Layer, PickingInfo } from '@deck.gl/core';
import { ColumnLayer, PolygonLayer, ScatterplotLayer } from '@deck.gl/layers';
import type maplibregl from 'maplibre-gl';
import { getJSON, type LayerController, type LayerMeta, type Selection } from '../../core/types.ts';
import { themeFor, overlayBeforeId } from '../../map/style.ts';

/** [lon, lat, battery %, range km, seconds since last report at feed time] */
type Scooter = [number, number, number, number, number];
interface ScooterData { scooters: Scooter[]; total: number; lastUpdated: number }
/** [lon, lat, bikes, docks, name] */
type Station = [number, number, number, number, string];
interface CabData { stations: Station[]; free: [number, number][]; totals: { stations: number; bikesAtStations: number; freeBikes: number }; lastUpdated: number }
interface ZoneData { noParking: number[][][]; hubsOnly: number[][][]; noRideThrough: number; lastUpdated: number }
interface Api<T> { updated: number | null; stale: boolean; error: string | null; data: T | null }

type RGB = [number, number, number];
type RGBA = [number, number, number, number];
interface Zone { rings: number[][][]; hubs: boolean }

const POLL_MS = 60_000;
const ZONES_MS = 6 * 3600_000;
const DOT_FROM = 13.2, DOT_TO = 14.2; // glow → dots crossfade
const ZONE_FROM = 13.8, ZONE_TO = 14.8;

const B_HIGH: RGB = [54, 226, 180];
const B_MID: RGB = [255, 200, 61];
const B_LOW: RGB = [255, 122, 61];
const B_UNKNOWN: RGB = [190, 200, 215];
const DB_RED: RGB = [236, 0, 22];
const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const battColor = (pct: number): RGB => (pct < 0 ? B_UNKNOWN : pct >= 50 ? B_HIGH : pct >= 20 ? B_MID : B_LOW);
const scooterKey = (s: Scooter) => `dott:${s[0]},${s[1]}`;
const stationKey = (s: Station) => `cab:${s[4]}@${s[0]},${s[1]}`;
const HEAT = 'sharing-heat';

function heatGeoJSON(sc: Scooter[]): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: sc.map((s) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [s[0], s[1]] } })) };
}

export default function createSharingLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let dott: Api<ScooterData> | null = null;
  let cab: Api<CabData> | null = null;
  let zones: { polys: Zone[]; at: number } | null = null;
  let zonesLoading = false;
  let scooterByKey = new Map<string, Scooter>();
  let stationByKey = new Map<string, Station>();
  let selected: string | null = null;
  let dark = true;
  let darkAt = 0;
  let version = 0; // bumps when data changes (updateTriggers)

  /** City-scale density glow: a MapLibre heatmap under the labels (re-added after style changes). */
  function ensureHeat(m: maplibregl.Map) {
    try {
      const data = heatGeoJSON(dott?.data?.scooters ?? []);
      const src = m.getSource(HEAT) as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(data);
      else m.addSource(HEAT, { type: 'geojson', data });
      if (!m.getLayer(HEAT)) m.addLayer({
        id: HEAT, type: 'heatmap', source: HEAT, maxzoom: DOT_TO + 0.5,
        paint: {
          'heatmap-weight': 0.35,
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 12, 1.1, 14, 1.6],
          'heatmap-radius': ['interpolate', ['exponential', 2], ['zoom'], 9, 6, 11, 12, 13, 26, 14, 40],
          'heatmap-color': [
            'interpolate', ['linear'], ['heatmap-density'],
            0, 'rgba(110,120,255,0)',
            0.1, 'rgba(110,120,255,0.12)',
            0.3, 'rgba(120,135,255,0.28)',
            0.55, 'rgba(150,160,255,0.42)',
            0.8, 'rgba(190,190,255,0.52)',
            1, 'rgba(230,225,255,0.6)',
          ],
          'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], DOT_FROM, 0.95, DOT_TO, 0],
        },
        layout: { visibility: ctrl.visible ? 'visible' : 'none' },
      }, overlayBeforeId(m));
    } catch (e) { console.warn('sharing heatmap: style not ready', e); }
  }

  async function poll() {
    const [d, c] = await Promise.allSettled([getJSON<Api<ScooterData>>('/api/feeds/dott-scooters'), getJSON<Api<CabData>>('/api/feeds/callabike')]);
    if (d.status === 'fulfilled') {
      const fresh = !!d.value.data && d.value.data.lastUpdated !== dott?.data?.lastUpdated;
      if (fresh) { scooterByKey = new Map(d.value.data!.scooters.map((s) => [scooterKey(s), s])); version++; }
      dott = { ...d.value, data: d.value.data ?? dott?.data ?? null };
      if (fresh && map) ensureHeat(map);
    } else dott = { updated: dott?.updated ?? null, stale: true, error: String(d.reason), data: dott?.data ?? null };
    if (c.status === 'fulfilled') {
      if (c.value.data && c.value.data.lastUpdated !== cab?.data?.lastUpdated) { stationByKey = new Map(c.value.data.stations.map((s) => [stationKey(s), s])); version++; }
      cab = { ...c.value, data: c.value.data ?? cab?.data ?? null };
    } else cab = { updated: cab?.updated ?? null, stale: true, error: String(c.reason), data: cab?.data ?? null };
  }

  async function loadZones() {
    zonesLoading = true;
    try {
      const z = await getJSON<Api<ZoneData>>('/api/feeds/dott-zones');
      if (z.data) {
        // flat rings → [[lon, lat], …] once
        const conv = (rings: number[][], hubs: boolean): Zone => ({ hubs, rings: rings.map((r) => { const out: number[][] = []; for (let i = 0; i < r.length; i += 2) out.push([r[i], r[i + 1]]); return out; }) });
        // hub-only zones first (large), strict no-parking zones on top
        const polys = [...z.data.hubsOnly.map((r) => conv(r, true)), ...z.data.noParking.map((r) => conv(r, false))];
        zones = { polys, at: Date.now() };
      }
    } catch { /* retried on the next frame that needs them */ } finally { zonesLoading = false; }
  }

  const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;

  function layers(nowMs: number): Layer[] {
    const zoom = map?.getZoom() ?? 13;
    if (nowMs - darkAt > 5000) { dark = themeFor(new Date(nowMs)).isDark; darkAt = nowMs; }
    const dotA = smooth((zoom - DOT_FROM) / (DOT_TO - DOT_FROM));
    const zoneA = smooth((zoom - ZONE_FROM) / (ZONE_TO - ZONE_FROM));
    const sc = dott?.data?.scooters ?? [];
    const st = cab?.data?.stations ?? [];
    const free = cab?.data?.free ?? [];
    const out: Layer[] = [];

    if (zoneA > 0.01) {
      if ((!zones || Date.now() - zones.at > ZONES_MS) && !zonesLoading) void loadZones();
      if (zones) out.push(new PolygonLayer<Zone>({
        id: 'sharing-zones', data: zones.polys,
        getPolygon: (d) => d.rings as any,
        getFillColor: (d) => (d.hubs ? [255, 180, 60, 7] : dark ? [255, 60, 80, 26] : [230, 40, 60, 24]) as RGBA,
        getLineColor: (d) => (d.hubs ? [255, 190, 80, dark ? 110 : 150] : dark ? [255, 90, 110, 150] : [210, 30, 50, 160]) as RGBA,
        lineWidthUnits: 'pixels', getLineWidth: (d) => (d.hubs ? 1.5 : 1.1), stroked: true, filled: true,
        opacity: zoneA,
        parameters: NO_DEPTH_WRITE,
        updateTriggers: { getFillColor: dark, getLineColor: dark },
      }));
    }
    if (dotA > 0.01 && sc.length) {
      out.push(new ScatterplotLayer<Scooter>({
        id: 'sharing-scooters', data: sc,
        getPosition: (s) => [s[0], s[1]], getRadius: 2.8, radiusUnits: 'meters', radiusMinPixels: 2.2, radiusMaxPixels: 6,
        getFillColor: (s) => (scooterKey(s) === selected ? [255, 255, 255, 255] : [...battColor(s[2]), 235]) as RGBA,
        stroked: true, getLineColor: dark ? [8, 20, 26, 170] : [255, 255, 255, 200], lineWidthMinPixels: 0.5,
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 200],
        opacity: dotA,
        updateTriggers: { getFillColor: [selected, version], getLineColor: dark },
        parameters: NO_DEPTH_WRITE,
      }));
    }
    if (st.length) {
      const near = clamp01((zoom - 12.5) / 1.2);
      out.push(new ScatterplotLayer<Station>({
        id: 'sharing-cab-halo', data: st,
        getPosition: (s) => [s[0], s[1]], getRadius: 9, radiusUnits: 'meters', radiusMinPixels: 2.5,
        getFillColor: [...DB_RED, dark ? 70 : 60] as RGBA,
        stroked: true, getLineColor: [255, 255, 255, dark ? 90 : 200], lineWidthMinPixels: 0.6, lineWidthMaxPixels: 1,
        opacity: 0.4 + 0.6 * near,
        parameters: NO_DEPTH_WRITE,
        updateTriggers: { getFillColor: dark, getLineColor: dark },
      }));
      if (near > 0.01) out.push(new ColumnLayer<Station>({
        id: 'sharing-cab', data: st,
        diskResolution: 10, radius: 3.2, extruded: true,
        getPosition: (s) => [s[0], s[1]],
        getElevation: (s) => 2 + Math.min(s[2], 15) * 1.2,
        getFillColor: (s) => (stationKey(s) === selected ? [255, 120, 130, 255] : s[2] === 0 ? [120, 40, 48, 235] : [...DB_RED, 245]) as RGBA,
        material: { ambient: 0.6, diffuse: 0.55, shininess: 24, specularColor: [255, 255, 255] },
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 90],
        opacity: near,
        updateTriggers: { getFillColor: [selected, version] },
      }));
    }
    if (free.length && dotA > 0.01) {
      out.push(new ScatterplotLayer<[number, number]>({
        id: 'sharing-cab-free', data: free,
        getPosition: (d) => d, getRadius: 2.6, radiusUnits: 'meters', radiusMinPixels: 2, radiusMaxPixels: 5,
        getFillColor: [...DB_RED, 240] as RGBA, stroked: true, getLineColor: [255, 255, 255, 200], lineWidthMinPixels: 0.6,
        opacity: dotA,
        parameters: NO_DEPTH_WRITE,
      }));
    }
    return out;
  }

  function scooterStats() {
    let high = 0, mid = 0, low = 0;
    for (const s of dott?.data?.scooters ?? []) { if (s[2] >= 50) high++; else if (s[2] >= 20) mid++; else if (s[2] >= 0) low++; }
    return { high, mid, low };
  }

  const ago = (s: number) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);

  const ctrl: LayerController = {
    id: 'sharing',
    label: 'E-scooters & bikes',
    visible: false,
    color: '#8C96FF',
    group: 'Move',
    start(m) {
      map = m;
      ensureHeat(m);
      void poll();
      setInterval(poll, POLL_MS);
    },
    onStyleLoad(m) { map = m; ensureHeat(m); },
    setVisible(v) {
      ctrl.visible = v;
      if (map?.getLayer(HEAT)) map.setLayoutProperty(HEAT, 'visibility', v ? 'visible' : 'none');
    },
    deckLayers(nowMs) { return ctrl.visible ? layers(nowMs) : []; },
    meta(): LayerMeta {
      const d = dott?.data, c = cab?.data;
      const updated = Math.min(dott?.updated ?? Infinity, cab?.updated ?? Infinity);
      const { high, mid, low } = scooterStats();
      const err = [dott?.error && `Dott: ${dott.error}`, cab?.error && `Call a Bike: ${cab.error}`].filter(Boolean).join(' · ') || null;
      const cabBikes = c ? c.totals.bikesAtStations + c.totals.freeBikes : 0;
      return {
        updated: Number.isFinite(updated) ? updated : null,
        stale: !!(dott?.stale || cab?.stale),
        error: err,
        summary: d || c ? `${(d?.total ?? 0).toLocaleString('en')} e-scooters · ${cabBikes.toLocaleString('en')} Call a Bike bikes` : err ? 'Sharing data unavailable' : 'Loading e-scooters…',
        stats: d || c ? { Scooters: d?.total ?? 0, 'Call a Bike': cabBikes, Stations: c?.totals.stations ?? 0 } : undefined,
        legend: d || c ? [
          { color: hex(B_HIGH), label: 'Scooter, battery ≥ 50 %', count: high },
          { color: hex(B_MID), label: 'Battery 20–50 %', count: mid },
          { color: hex(B_LOW), label: 'Battery < 20 %', count: low },
          { color: hex(DB_RED), label: 'Call a Bike station', count: c?.totals.stations ?? 0 },
          { color: '#FF5A64', label: 'No scooter parking (zoom in)' },
          { color: '#FFBE50', label: 'Scooter parking at hubs only' },
        ] : undefined,
      };
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if (id === 'sharing-scooters' && info.object) {
        const s = info.object as Scooter;
        const key = scooterKey(s);
        const feedAge = dott?.data ? (Date.now() - dott.data.lastUpdated) / 1000 : 0;
        return {
          kind: 'other', key,
          title: 'Dott e-scooter',
          subtitle: s[2] >= 0 ? `${s[2]} % battery${s[3] >= 0 ? ` · ~${s[3]} km range` : ''}` : 'battery unknown',
          color: hex(battColor(s[2])),
          basis: 'observed',
          asOf: dott?.data?.lastUpdated ?? dott?.updated ?? null,
          fields: [
            ['Battery', s[2] >= 0 ? `${s[2]} %` : '–'],
            ['Range', s[3] >= 0 ? `~${s[3]} km` : '–'],
            ['Last reported', s[4] >= 0 ? `${ago(s[4] + feedAge)} ago` : '–'],
            ['Note', 'GBFS vehicle ids rotate after each ride, so a scooter can’t be followed between snapshots.'],
            ['Source', 'Dott Berlin GBFS (CC BY 4.0)'],
          ],
          position: () => (scooterByKey.has(key) ? [s[0], s[1]] : null),
        };
      }
      if (id === 'sharing-cab' && info.object) {
        const s = info.object as Station;
        const key = stationKey(s);
        return {
          kind: 'bikeStation', key,
          title: s[4] || 'Call a Bike station',
          subtitle: `Call a Bike · ${s[2] === 0 ? 'empty' : `${s[2]} bike${s[2] === 1 ? '' : 's'} available`}`,
          color: hex(DB_RED),
          basis: 'observed',
          get asOf() { return cab?.updated ?? null; },
          get fields() {
            const cur = stationByKey.get(key) ?? s;
            return [
              ['Bikes available', String(cur[2])],
              ['Free docks / spaces', String(cur[3])],
              ['Source', 'Deutsche Bahn Connect, via MobiData BW (dl-de/by-2.0)'],
            ] as [string, string][];
          },
          position: () => (stationByKey.has(key) || !cab?.data ? [s[0], s[1]] : null),
        };
      }
      return null;
    },
    setSelected(key) { selected = key; },
    // "Near me" card: nearest scooters (battery ≥ 20 %) and Call a Bike stations with a bike, from the last poll
    nearby(lon, lat, limit) {
      const d = (x: number, y: number) => Math.round(Math.hypot((x - lon) * 67_800, (y - lat) * 111_320));
      const sc = (dott?.data?.scooters ?? []).filter((s) => s[2] < 0 || s[2] >= 20).map((s) => ({ s, m: d(s[0], s[1]) })).sort((a, b) => a.m - b.m).slice(0, 1);
      const st = (cab?.data?.stations ?? []).filter((s) => s[2] > 0).map((s) => ({ s, m: d(s[0], s[1]) })).sort((a, b) => a.m - b.m).slice(0, 1);
      return [
        ...sc.map(({ s, m }) => ({ key: scooterKey(s), title: 'Dott e-scooter', detail: s[2] >= 0 ? `${s[2]} % battery${s[3] >= 0 ? ` · ~${s[3]} km` : ''}` : 'battery unknown', lon: s[0], lat: s[1], dist: m, color: hex(battColor(s[2])), select: () => ctrl.select!({ layer: { id: 'sharing-scooters' }, object: s } as unknown as PickingInfo) })),
        ...st.map(({ s, m }) => ({ key: stationKey(s), title: s[4] || 'Call a Bike station', detail: `Call a Bike · ${s[2]} bike${s[2] === 1 ? '' : 's'}`, lon: s[0], lat: s[1], dist: m, color: hex(DB_RED), select: () => ctrl.select!({ layer: { id: 'sharing-cab' }, object: s } as unknown as PickingInfo) })),
      ].sort((a, b) => a.dist - b.dist).slice(0, limit);
    },
  };
  return ctrl;
}
