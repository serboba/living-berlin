// Air quality: Berlin's official BLUME monitoring stations (gaps filled from UBA), served by /api/feeds/air-quality.
// Each station is a soft, slowly breathing dome of light with a wide light pool on the ground, coloured by its European
// Air Quality Index band (EEA colours) from the worst of PM2.5, PM10, NO2 and O3. Only stations with a value in the
// last three hours are shown; nothing is interpolated between stations.
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import type { AirData, AirStation, Pollutant } from '../../../../server/src/feeds/air.ts';
import { blendFor, fmtAgo, fmtTime, groundGlow, hexRgb, isDark, pollFeed, type RGB } from './_glow.ts';

const ID = 'air';
const POLL_MS = 10 * 60_000;
const DOME_M = 300;

/** EEA European Air Quality Index colours and labels, band 1..6. */
export const BANDS: { label: string; color: string }[] = [
  { label: 'Good', color: '#50f0e6' },
  { label: 'Fair', color: '#50ccaa' },
  { label: 'Moderate', color: '#f0e641' },
  { label: 'Poor', color: '#ff5050' },
  { label: 'Very poor', color: '#960032' },
  { label: 'Extremely poor', color: '#7d2181' },
];
const BAND_RGB: RGB[] = BANDS.map((b) => hexRgb(b.color));
const NAMES: Record<Pollutant, string> = { pm25: 'PM2.5', pm10: 'PM10', no2: 'NO₂', o3: 'O₃' };
/** Same limits as the server (EEA bands, µg/m³), to classify the city medians. */
const LIMITS: Record<Pollutant, number[]> = { pm25: [5, 15, 50, 90, 140], pm10: [15, 45, 120, 195, 270], no2: [10, 25, 60, 100, 150], o3: [60, 100, 120, 160, 180] };
const bandOf = (p: Pollutant, v: number | null) => (v === null ? null : (LIMITS[p].findIndex((l) => v <= l) + 1 || 6));
const colorOf = (s: AirStation): RGB => (s.aqi ? BAND_RGB[s.aqi - 1] : [170, 180, 195]);
const TYPE: Record<string, string> = { traffic: 'Traffic station', background: 'Urban background', suburb: 'Suburban background' };
const LQI = ['very good', 'good', 'satisfactory', 'sufficient', 'poor', 'very poor'];

/** Unit hemisphere (z up), 28 × 10 segments, with normals for soft shading. */
function hemisphere() {
  const SEG = 28, RINGS = 10;
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  for (let r = 0; r <= RINGS; r++) {
    const phi = (r / RINGS) * (Math.PI / 2); // 0 = horizon, π/2 = top
    for (let s = 0; s <= SEG; s++) {
      const th = (s / SEG) * Math.PI * 2;
      const x = Math.cos(phi) * Math.cos(th), y = Math.cos(phi) * Math.sin(th), z = Math.sin(phi);
      pos.push(x, y, z); nrm.push(x, y, z);
    }
  }
  for (let r = 0; r < RINGS; r++) {
    for (let s = 0; s < SEG; s++) {
      const a = r * (SEG + 1) + s, b = a + SEG + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1); // counter-clockwise seen from outside
    }
  }
  return {
    attributes: { positions: { size: 3, value: new Float32Array(pos) }, normals: { size: 3, value: new Float32Array(nrm) } },
    indices: { size: 1, value: new Uint16Array(idx) },
  };
}

const fmtVal = (v: number | null) => (v === null ? '–' : `${Math.round(v)} µg/m³`);

/**
 * How much of the domes and pools to draw at this zoom: full from district scale out, gone at street scale. Close to
 * the ground a 300 m dome fills the view as a flat teal wash with a hard silhouette arc, and the 2.4 km pool tints
 * every street, so the domes fade out between z13.6 and z15.2 and the pools to a faint trace. Uniform-only (opacity).
 */
function nearFade(z: number) {
  const t = Math.min(1, Math.max(0, (z - 13.6) / 1.6));
  return 1 - t * t * (3 - 2 * t);
}

export default function createAirLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let data: AirData | null = null;
  let shown: AirStation[] = [];
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading air quality…' };
  let gen = 0;
  const mesh = hemisphere();

  function update(e: { updated: number | null; stale: boolean; error?: string | null; data: AirData | null }) {
    if (e.data?.stations) {
      data = e.data;
      shown = data.stations.filter((s) => s.aqi !== null);
      gen++;
    }
    const c = data?.city;
    // "Typical" city air: the band of the per-pollutant medians (worst pollutant); "worst" = the worst station.
    let typical: number | null = null;
    let typicalBy: Pollutant | null = null;
    if (c) for (const p of ['pm25', 'pm10', 'no2', 'o3'] as Pollutant[]) {
      const b = bandOf(p, c.median[p]);
      if (b !== null && (typical === null || b > typical)) { typical = b; typicalBy = p; }
    }
    const worst = c?.worst ? data!.stations.find((s) => s.name === c.worst) : null;
    const counts = BANDS.map((_, i) => shown.filter((s) => s.aqi === i + 1).length);
    meta = {
      updated: e.updated,
      stale: e.stale,
      error: e.error ?? null,
      summary: typical
        ? `${BANDS[typical - 1].label} across Berlin${worst && worst.aqi && worst.aqi > typical ? ` · ${BANDS[worst.aqi - 1].label.toLowerCase()} at ${worst.name} (${NAMES[worst.dominant!]} ${Math.round(worst[worst.dominant!]!)} µg/m³)` : ''}`
        : e.error ? 'Air quality unavailable' : 'No recent air measurements',
      stats: c && typical
        ? {
            'Air quality': BANDS[typical - 1].label,
            ...(c.median.pm25 !== null ? { 'PM2.5': `${Math.round(c.median.pm25)} µg/m³` } : {}),
            ...(c.median.no2 !== null ? { 'NO₂': `${Math.round(c.median.no2)} µg/m³` } : {}),
            ...(c.median.o3 !== null ? { 'O₃': `${Math.round(c.median.o3)} µg/m³` } : {}),
            Stations: shown.length,
          }
        : undefined,
      legend: data
        ? [
            ...BANDS.map((b, i) => ({ color: b.color, label: `${b.label} (EAQI ${i + 1})`, count: counts[i] })).filter((l, i) => i < 3 || l.count),
            ...(typicalBy ? [{ color: '#ffffff', label: `City medians · driven by ${NAMES[typicalBy]}` }] : []),
          ]
        : undefined,
    };
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Air quality',
    color: '#50ccaa',
    group: 'Nature',
    visible: true,
    start(m: maplibregl.Map) {
      map = m;
      pollFeed<AirData>('air-quality', POLL_MS, update);
    },
    setVisible(v) { ctrl.visible = v; },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!shown.length || !ctrl.visible) return [];
      const dark = isDark(nowMs);
      const t = nowMs / 1000;
      const breathe = (s: AirStation) => 1 + 0.05 * Math.sin(t * 0.9 + s.lon * 300 + s.lat * 170);
      const tick = Math.floor(t * 10);
      const k = nearFade(map?.getZoom() ?? 12);
      const kq = Math.round(k * 20) / 20; // apex height: quantised (it is an attribute)
      const layers: Layer[] = [
        groundGlow<AirStation>({
          id: `${ID}-pool`, data: shown, dark, position: (s) => [s.lon, s.lat, 0.3],
          size: (s) => (s.code === selected ? 2900 : 2400) * breathe(s),
          color: (s) => [...colorOf(s), dark ? 96 : 70] as [number, number, number, number],
          opacity: 0.25 + 0.75 * k,
          trigger: `${gen}|${selected}|${tick}`,
        }),
      ];
      if (k > 0.01) layers.push(
        new SimpleMeshLayer<AirStation>({
          id: `${ID}-dome`, data: shown, mesh: mesh as any,
          getPosition: (s) => [s.lon, s.lat, 0],
          getScale: (s) => { const k = breathe(s) * (s.code === selected ? 1.15 : 1); return [DOME_M * k, DOME_M * k, DOME_M * 0.62 * k]; },
          getColor: (s) => [...colorOf(s), s.code === selected ? 110 : dark ? 56 : 76] as [number, number, number, number],
          opacity: k,
          material: { ambient: 0.75, diffuse: 0.5, shininess: 60, specularColor: [255, 255, 255] },
          pickable: true,
          autoHighlight: true,
          highlightColor: [255, 255, 255, 50],
          parameters: { ...blendFor(dark), cullMode: 'back' } as any,
          updateTriggers: { getScale: `${gen}|${selected}|${tick}`, getColor: `${gen}|${selected}|${dark}` },
        }),
      );
      // a bright point of light at the apex; it sinks to street level as the dome fades out, and is the tap target there
      layers.push(groundGlow<AirStation>({
        id: `${ID}-core`, data: shown, dark, billboard: true,
        position: (s) => [s.lon, s.lat, (12 + (DOME_M * 0.62 - 12) * kq) * breathe(s)],
        size: (s) => (s.code === selected ? 40 : 26),
        color: (s) => [...colorOf(s), 230] as [number, number, number, number],
        pickable: true,
        trigger: `${gen}|${selected}|${tick}`,
      }));
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (!info.object || (info.layer?.id !== `${ID}-dome` && info.layer?.id !== `${ID}-core`)) return null;
      const s = info.object as AirStation;
      const band = s.aqi ? BANDS[s.aqi - 1] : null;
      const fromUba = Object.values(s.src ?? {}).includes('UBA');
      const fields: [string, string][] = [
        ['European AQI', band ? `${band.label} (${s.aqi} of 6)${s.dominant ? ` · set by ${NAMES[s.dominant]}` : ''}` : '–'],
        ['PM2.5', fmtVal(s.pm25)],
        ['PM10', fmtVal(s.pm10)],
        ['NO₂', fmtVal(s.no2)],
        ['O₃', fmtVal(s.o3)],
      ];
      if (s.lqi !== null) fields.push(['Berlin LQI', `${s.lqi} · ${LQI[Math.round(s.lqi) - 1] ?? ''}`]);
      fields.push(['Hourly mean', s.t ? `hour ending ${fmtTime(s.t)} (${fmtAgo(Date.parse(s.t))})` : '–']);
      if (s.address) fields.push(['Address', s.address]);
      fields.push(['Source', fromUba ? 'BLUME (SenMVKU) · some values via UBA' : 'BLUME (SenMVKU)']);
      return {
        kind: 'other',
        key: `air:${s.code}`,
        title: `${s.name}`,
        subtitle: `${TYPE[s.type] ?? 'Air station'} · ${band?.label ?? 'no index'}`,
        color: band?.color ?? '#aab4c3',
        basis: 'observed',
        asOf: s.t ? Date.parse(s.t) || null : null,
        fields,
        position: () => {
          const cur = data?.stations.find((x) => x.code === s.code);
          return cur ? [cur.lon, cur.lat] : null;
        },
      };
    },
    setSelected(key) { selected = key?.startsWith('air:') ? key.slice(4) : null; },
  };
  return ctrl;
}
