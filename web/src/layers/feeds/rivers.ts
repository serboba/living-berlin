// Rivers & canals: live water levels at the PEGELONLINE gauges in Berlin (served by /api/feeds/pegelonline).
// Each gauge is a luminous glass "gauge staff" standing in the water: the glass spans the record low (NNW) to the
// record high (HHW), the glowing fill rises to the current level and thin rings mark mean low (MNW), mean (MW) and mean
// high water (MHW). Heights are the real centimetres ×20 (1 cm → 20 cm), so the gap between the fill and the MW ring is
// the deviation from the mean ×20; the card shows the real values. Locks (upper/lower gauge pairs) get a light "step"
// whose height is the real head difference ×20. Colour: amber below the mean, aqua near it, blue/violet above, magenta
// above mean high water.
import { ColumnLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import type { Gauge, RiversData } from '../../../../server/src/feeds/rivers.ts';
import { clamp01, fmtAgo, fmtTime, groundGlow, hexRgb, isDark, mixRgb, pollFeed, rgbHex, type RGB, blendFor, CHARSET } from './_glow.ts';

const ID = 'rivers';
const POLL_MS = 5 * 60_000; // server refreshes every 15 min; 5 min keeps the client within a few minutes of it
const EXAG = 20; // vertical exaggeration: 1 cm of water → 20 cm on the map
const STEM = 26; // m of plain stem under the record-low mark, so shallow gauges stay visible
const M = EXAG / 100; // metres on the map per real cm

const C_LOW = hexRgb('#ffb547');
const C_MEAN = hexRgb('#5ce1e6');
const C_ABOVE = hexRgb('#8c7bff');
const C_HIGH = hexRgb('#ff5ca8');

/** Position of the level relative to the mean, in units of the mean-low / mean-high band: −1 = MNW, 0 = MW, +1 = MHW. */
export function relToMean(g: Pick<Gauge, 'level' | 'mw' | 'mnw' | 'mhw'>): number | null {
  if (g.mw === null) return null;
  const d = g.level - g.mw;
  if (d >= 0) return g.mhw !== null && g.mhw > g.mw ? d / (g.mhw - g.mw) : null;
  return g.mnw !== null && g.mw > g.mnw ? d / (g.mw - g.mnw) : null;
}

function colorOf(g: Gauge): RGB {
  if (g.state === 'high') return C_HIGH;
  const r = relToMean(g);
  if (r === null) return g.state === 'low' ? C_LOW : C_MEAN;
  if (r < 0) return mixRgb(C_MEAN, C_LOW, clamp01(-r * 0.9 + (g.state === 'low' ? 1 : 0)));
  return r <= 1 ? mixRgb(C_MEAN, C_ABOVE, clamp01(r)) : mixRgb(C_ABOVE, C_HIGH, clamp01(r - 1));
}

function bandOf(g: Gauge): 'low' | 'mean' | 'above' | 'high' {
  if (g.state === 'high') return 'high';
  if (g.state === 'low') return 'low';
  const r = relToMean(g) ?? 0;
  return r < -0.5 ? 'low' : r > 0.5 ? 'above' : 'mean';
}

/** Heights in map metres above the water (record low → STEM). */
const zOf = (g: Gauge, cm: number | null) => (cm === null ? null : STEM + (cm - (g.nnw ?? Math.min(g.level, g.mnw ?? g.level))) * M);

const signed = (v: number, unit: string, digits = 0) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v).toFixed(digits)} ${unit}`;

interface Mark { g: Gauge; z: number; k: 'MNW' | 'MW' | 'MHW' }
const NONE: Lock[] = [];

interface Lock { key: string; upper: Gauge; lower: Gauge; head: number | null; path: [number, number, number][]; label: [number, number, number] }

function locksOf(gs: Gauge[]): Lock[] {
  const by = new Map<string, Partial<Record<'upper' | 'lower', Gauge>>>();
  for (const g of gs) if (g.lock && g.side) (by.get(g.lock) ?? by.set(g.lock, {}).get(g.lock)!)[g.side] = g;
  const out: Lock[] = [];
  for (const [key, p] of by) {
    if (!p.upper || !p.lower) continue;
    const head = p.upper.surface !== null && p.lower.surface !== null ? p.upper.surface - p.lower.surface : null;
    const zl = 1.5;
    const zu = zl + Math.max(0, (head ?? 0) * EXAG);
    const mid: [number, number] = [(p.upper.lon + p.lower.lon) / 2, (p.upper.lat + p.lower.lat) / 2];
    out.push({
      key, upper: p.upper, lower: p.lower, head,
      path: [[p.upper.lon, p.upper.lat, zu], [mid[0], mid[1], zu], [mid[0], mid[1], zl], [p.lower.lon, p.lower.lat, zl]],
      label: [mid[0], mid[1], zu + 6],
    });
  }
  return out;
}

export default function createRiversLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let data: RiversData | null = null;
  let locks: Lock[] = [];
  let lockLabels: Lock[] = [];
  let marks: Mark[] = [];
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading water levels…' };
  let gen = 0;

  function update(e: { updated: number | null; stale: boolean; error?: string | null; data: RiversData | null }) {
    if (e.data?.gauges?.length) {
      data = e.data;
      locks = locksOf(data.gauges);
      // built once per update (new arrays every frame would make deck.gl rebuild the attributes every frame)
      lockLabels = locks.filter((l) => l.head !== null);
      marks = data.gauges.flatMap((g) => (['mnw', 'mw', 'mhw'] as const).flatMap((k) => {
        const z = zOf(g, g[k]);
        return z === null ? [] : [{ g, z, k: k.toUpperCase() as Mark['k'] }];
      }));
      gen++;
    }
    const gs = data?.gauges ?? [];
    const count = { low: 0, mean: 0, above: 0, high: 0 };
    gs.forEach((g) => count[bandOf(g)]++);
    // Headline: the Spree in the city centre (Mühlendamm lower gauge), else the first gauge.
    const head = gs.find((g) => g.place === 'Mühlendamm' && g.side === 'lower') ?? gs.find((g) => g.water === 'Spree') ?? gs[0];
    const rising = gs.filter((g) => g.trend === 'rising').length;
    const falling = gs.filter((g) => g.trend === 'falling').length;
    const state = count.high ? `${count.high} above mean high water` : count.low ? `${count.low} low` : 'all near normal';
    const wt = data?.waterTemp;
    meta = {
      updated: e.updated,
      stale: e.stale,
      error: e.error ?? null,
      summary: gs.length ? `${gs.length} gauges · ${state}${rising || falling ? ` · ${rising} rising, ${falling} falling` : ''}` : e.error ? 'Water levels unavailable' : 'No gauge data',
      stats: gs.length
        ? {
            ...(head ? { [`${head.water} ${head.place}`]: `${Math.round(head.level)} cm` } : {}),
            ...(head && head.mw !== null ? { 'vs mean': signed(head.level - head.mw, 'cm') } : {}),
            Gauges: gs.length,
            ...(locks.length ? { Locks: locks.length } : {}),
            ...(wt ? { [`Water ${wt.water}`]: `${wt.value.toFixed(1)} °C` } : {}),
          }
        : undefined,
      legend: gs.length
        ? [
            { color: rgbHex(C_LOW), label: 'Below mean (toward MNW)', count: count.low },
            { color: rgbHex(C_MEAN), label: 'Near mean water (MW)', count: count.mean },
            { color: rgbHex(C_ABOVE), label: 'Above mean (toward MHW)', count: count.above },
            { color: rgbHex(C_HIGH), label: 'Above mean high water', count: count.high },
            { color: '#ffffff', label: `Heights ×${EXAG}: ring = mean level` },
          ]
        : undefined,
    };
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Rivers & canals',
    color: '#5ce1e6',
    group: 'Nature',
    visible: true,
    start(m: maplibregl.Map) {
      map = m;
      pollFeed<RiversData>('pegelonline', POLL_MS, update);
    },
    setVisible(v) { ctrl.visible = v; },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!data || !ctrl.visible) return [];
      const zoomNow = () => map?.getZoom() ?? 13;
      const gs = data.gauges;
      const dark = isDark(nowMs);
      const t = nowMs / 1000;
      const sel = selected;
      const pulse = (g: Gauge) => 0.82 + 0.18 * Math.sin(t * 1.6 + g.lon * 400);
      const glass: [number, number, number, number] = dark ? [190, 230, 255, 34] : [40, 70, 100, 40];
      const layers: Layer[] = [
        // light pool on the water
        groundGlow<Gauge>({
          id: `${ID}-pool`, data: gs, dark, position: (g) => [g.lon, g.lat, 0.5],
          size: (g) => (g.id === sel ? 460 : 340),
          color: (g) => [...colorOf(g), dark ? Math.round(190 * pulse(g)) : 120] as [number, number, number, number],
          trigger: `${gen}|${sel}|${Math.floor(t * 12)}`,
        }),
        // glass sheath: record low → record high
        new ColumnLayer<Gauge>({
          id: `${ID}-glass`, data: gs, diskResolution: 24, radius: 13, extruded: true,
          getPosition: (g) => [g.lon, g.lat],
          getElevation: (g) => zOf(g, g.hhw ?? Math.max(g.level, g.mhw ?? g.level)) ?? STEM,
          getFillColor: glass,
          material: false,
          pickable: true,
          parameters: { depthWriteEnabled: false } as any,
          updateTriggers: { getElevation: gen },
        }),
        // the water column: glowing fill up to the current level
        new ColumnLayer<Gauge>({
          id: `${ID}-fill`, data: gs, diskResolution: 24, radius: 9, extruded: true,
          getPosition: (g) => [g.lon, g.lat],
          getElevation: (g) => zOf(g, g.level) ?? STEM,
          getFillColor: (g) => {
            const c = colorOf(g);
            return g.id === sel ? [Math.min(255, c[0] + 50), Math.min(255, c[1] + 50), Math.min(255, c[2] + 50), 255] : [...c, 235];
          },
          material: { ambient: 0.85, diffuse: 0.35, shininess: 40, specularColor: [255, 255, 255] },
          pickable: true,
          autoHighlight: true,
          highlightColor: [255, 255, 255, 80],
          updateTriggers: { getElevation: gen, getFillColor: `${gen}|${sel}` },
        }),
        // mean low / mean / mean high rings on the glass
        new ScatterplotLayer<Mark>({
          id: `${ID}-marks`,
          data: marks,
          getPosition: (d) => [d.g.lon, d.g.lat, d.z],
          getRadius: (d) => (d.k === 'MW' ? 19 : 16),
          radiusUnits: 'meters',
          filled: false,
          stroked: true,
          getLineColor: (d) => (dark
            ? d.k === 'MW' ? [255, 255, 255, 235] : [200, 230, 255, 110]
            : d.k === 'MW' ? [20, 40, 60, 230] : [40, 70, 100, 120]),
          getLineWidth: (d) => (d.k === 'MW' ? 1.8 : 1),
          lineWidthUnits: 'pixels',
          parameters: { depthWriteEnabled: false } as any,
          updateTriggers: { getLineColor: dark, getPosition: gen },
        }),
        // luminous cap at the water surface in the gauge (visible from far away too)
        groundGlow<Gauge>({
          id: `${ID}-cap`, data: gs, dark, billboard: true,
          position: (g) => [g.lon, g.lat, zOf(g, g.level) ?? STEM],
          size: (g) => (g.id === sel ? 60 : 40) * pulse(g),
          color: (g) => [...colorOf(g), dark ? 235 : 190] as [number, number, number, number],
          trigger: `${gen}|${sel}|${Math.floor(t * 12)}`,
        }),
      ];
      // level readout above each staff (close up only)
      if (zoomNow() >= 13.8) {
        layers.push(new TextLayer<Gauge>({
          id: `${ID}-level`, data: gs,
          getPosition: (g) => [g.lon, g.lat, (zOf(g, g.hhw ?? g.level) ?? STEM) + 8],
          getText: (g) => `${Math.round(g.level)} cm ${g.trend === 'rising' ? '↑' : g.trend === 'falling' ? '↓' : '→'}`,
          getSize: 12, sizeUnits: 'pixels', fontFamily: 'Mona Sans Variable, system-ui, sans-serif', fontWeight: 650, characterSet: CHARSET,
          getColor: (g) => (dark ? [...colorOf(g), 245] : [15, 45, 70, 240]) as [number, number, number, number],
          outlineWidth: 2, outlineColor: dark ? [6, 14, 24, 210] : [255, 255, 255, 230], fontSettings: { sdf: true },
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getColor: `${gen}|${dark}`, getText: gen, getPosition: gen },
        }));
      }
      if (locks.length) {
        layers.push(
          new PathLayer<Lock>({
            id: `${ID}-lock-glow`, data: locks, getPath: (l) => l.path as any,
            getColor: dark ? [140, 230, 255, 80] : [30, 110, 150, 60], getWidth: 10, widthUnits: 'pixels',
            capRounded: true, jointRounded: true, billboard: true,
            parameters: blendFor(dark) as any, updateTriggers: { getColor: dark },
          }),
          new PathLayer<Lock>({
            id: `${ID}-lock`, data: locks, getPath: (l) => l.path as any,
            getColor: dark ? [225, 250, 255, 240] : [15, 80, 115, 230], getWidth: 2.4, widthUnits: 'pixels',
            capRounded: true, jointRounded: true, billboard: true,
            parameters: { depthWriteEnabled: false } as any, updateTriggers: { getColor: dark },
          }),
          new TextLayer<Lock>({
            id: `${ID}-lock-label`, data: zoomNow() >= 12.8 ? lockLabels : NONE,
            getPosition: (l) => l.label,
            getText: (l) => `${l.key} lock  ${l.head!.toFixed(2)} m`,
            getSize: 11, sizeUnits: 'pixels', fontFamily: 'Mona Sans Variable, system-ui, sans-serif', fontWeight: 600, characterSet: CHARSET,
            getColor: dark ? [225, 245, 255, 230] : [20, 50, 70, 230],
            outlineWidth: 2, outlineColor: dark ? [6, 18, 28, 200] : [255, 255, 255, 220], fontSettings: { sdf: true },
            getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
            parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getColor: dark, getOutlineColor: dark },
          }),
        );
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (!info.object || !info.layer?.id.startsWith(`${ID}-`)) return null;
      const g0 = info.object as Gauge;
      if (!g0?.id || typeof g0.level !== 'number') return null;
      const key = `gauge:${g0.id}`;
      const lock = locks.find((l) => l.upper.id === g0.id || l.lower.id === g0.id);
      const g = g0;
      const sideTxt = g.side === 'upper' ? ' (upper water)' : g.side === 'lower' ? ' (lower water)' : '';
      const dev = g.mw !== null ? g.level - g.mw : null;
      const fields: [string, string][] = [
        ['Water', g.water === g.waterLong ? g.water : `${g.water} · ${g.waterLong}${g.km !== null ? ` km ${g.km}` : ''}`],
        ['Level', `${Math.round(g.level)} cm at ${fmtTime(g.t)}`],
        ['Trend', g.trendCmH === null ? '–' : `${g.trend}${g.trend === 'steady' ? '' : ` (${signed(g.trendCmH, 'cm/h', 1)})`} over 2 h`],
        ['vs mean (MW)', dev === null ? '–' : `${signed(dev, 'cm')} (MW ${g.mw} cm)`],
        ['Mean low / high', `${g.mnw ?? '–'} / ${g.mhw ?? '–'} cm`],
        ['Record low / high', `${g.nnw ?? '–'} / ${g.hhw ?? '–'} cm`],
      ];
      if (g.surface !== null) fields.push(['Water surface', `${g.surface.toFixed(2)} m above sea level (NHN)`]);
      if (lock && lock.head !== null) fields.push(['Lock step', `${lock.head.toFixed(2)} m between upper and lower water`]);
      fields.push(['Status', g.state === 'unknown' ? 'no classification' : `${g.state} (PEGELONLINE)`]);
      fields.push(['Measured', fmtAgo(Date.parse(g.t))]);
      fields.push(['Map height', `×${EXAG} exaggerated`]);
      return {
        kind: 'other',
        key,
        title: `${g.place}${sideTxt}`,
        subtitle: `${g.water} · ${Math.round(g.level)} cm${g.trend ? ` · ${g.trend}` : ''}`,
        color: rgbHex(colorOf(g)),
        basis: 'observed',
        asOf: Date.parse(g.t) || null,
        fields,
        position: () => {
          const cur = data?.gauges.find((x) => x.id === g.id);
          return cur ? [cur.lon, cur.lat] : null;
        },
      };
    },
    setSelected(key) { selected = key?.startsWith('gauge:') ? key.slice(6) : null; },
  };
  return ctrl;
}
