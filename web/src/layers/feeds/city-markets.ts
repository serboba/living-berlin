// Markets: Christmas markets (berlin.de, seasonal) and weekly markets (OpenStreetMap), from /api/feeds/city-markets.
// Christmas markets in season are big 3D Christmas trees (deliberately exaggerated: ~50 m tall at street level and
// scaled up further when zoomed out so they stay findable from the whole-city view), with a gold star on top. While the
// market is open the tree is wrapped in twinkling fairy lights and casts a warm glow on the ground; closed (or not
// today) the lights are dimmed (night) or off (day). Geometry lives in _xmas-tree.ts.
// Weekly markets are smaller copper beacons that only light up during market hours. Outside the Christmas season the
// layer simply shows the weekly markets.
import { ArcLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { ADDITIVE, FONT, NO_DEPTH, ON_TOP, registerLabels, requestLabels, berlinDay, fmtDate, hex, isDark, poller, BEAM_EPS, smooth, stateAt, statusText, todayText, type Api, type Hours, type OpenState, type RGB, type RGBA } from './_city.ts';
import { LIGHT_COLORS, LIGHT_GROUPS, STAR_MESH, STAR_Z, TREE_LO, TREE_MESH, lightLayout } from './_xmas-tree.ts';

interface Market {
  id: string;
  kind: 'xmas' | 'weekly';
  lon: number;
  lat: number;
  name: string;
  district?: string;
  address?: string;
  hours: string;
  from?: string;
  to?: string;
  www?: string;
  notes?: string;
}
interface MarketsData { xmasFetchedAt: number | null; osmBase: string | null; markets: Market[]; hours: Hours }

interface Item { m: Market; i: number; open: boolean; approx: boolean; h: number; seed: number }
interface LightSet { length: number; attributes: { getPosition: { value: Float32Array; size: 3 }; getFillColor: { value: Uint8Array; size: 4; normalized: true } } }

const POLL_MS = 10 * 60_000;
const GOLD: RGB = [255, 200, 90];
const COPPER: RGB = [255, 150, 80];
const COPPER_DAY: RGB = [190, 96, 40];
const TREE_H = 50; // Christmas tree height at street level (m), star included
const TREE_GREEN = '#2f8a46';
const TREE_LOD_Z = 13; // simpler tree mesh below this zoom
// dev pages (/dev/city.html?t=<ISO time>) preview another time: shift the market clock along with the base map
const devT = typeof location !== 'undefined' && location.pathname.includes('/dev/') ? Date.parse(new URLSearchParams(location.search).get('t') ?? '') : NaN;
const devShift = Number.isFinite(devT) ? devT - Date.now() : 0;
const clock = () => Date.now() + devShift;
/** Tree scale factor at a zoom: 1 close in (z ≳ 16.5), growing when zoomed out so a tree stays ~50–95 px tall. */
function treeScale(z: number): number {
  const mpp = 47_650 / 2 ** z; // metres per CSS pixel at Berlin's latitude (512 px tiles)
  const px = 50 + (95 - 50) * Math.min(1, Math.max(0, (z - 10) / 5));
  const s = Math.max(1, (px * mpp) / TREE_H);
  return Math.round(s * 50) / 50; // quantised: the light positions are rebuilt only when this changes
}

const PICK_IDS = new Set(['markets-base', 'markets-tree', 'markets-star']);
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; };

export default function createMarketsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api<MarketsData> | null = null;
  let data: MarketsData | null = null;
  let items: Item[] = [];
  let xmasItems: Item[] = [];
  let labelItems: Item[] = [];
  let weeklyItems: Item[] = [];
  let beamCache: { src: Item[]; data: Item[] } = { src: [], data: [] };
  let lightCache: { key: string; open: LightSet[]; closed: LightSet; all: LightSet } | null = null;
  let scale = 1; // current tree scale (treeScale of the zoom), also used for label heights
  let byKey = new Map<string, Item>();
  let evalMinute = -1;
  let version = 0;
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading markets…' };

  const labelZ = (it: Item) => (it.m.kind === 'xmas' ? it.h * scale * 1.04 : it.h);
  const state = (it: Item, now: number): OpenState => (data ? stateAt(data.hours.iv[it.i], data.hours, now, true) : { status: 'unknown', next: null, approx: false });

  function evaluate(now: number) {
    if (!data) return;
    const minute = Math.floor(now / 60_000);
    if (minute === evalMinute) return;
    evalMinute = minute;
    const today = berlinDay(now);
    const out: Item[] = [];
    data.markets.forEach((m, i) => {
      if (m.kind === 'xmas' && !(m.from && m.to && m.from <= today && today <= m.to)) return; // not in season today
      const s = stateAt(data!.hours.iv[i], data!.hours, now, true);
      const open = s.status === 'open';
      const seed = hash(m.id);
      const h = m.kind === 'xmas' ? TREE_H : open ? 70 + 20 * seed : 0; // xmas: tree height before zoom scaling
      out.push({ m, i, open, approx: s.approx, h, seed });
    });
    items = out;
    xmasItems = out.filter((x) => x.m.kind === 'xmas');
    weeklyItems = out.filter((x) => x.m.kind === 'weekly');
    byKey = new Map(out.map((x) => [x.m.id, x]));
    version++;
    requestLabels();
    const xm = out.filter((x) => x.m.kind === 'xmas');
    const wk = out.filter((x) => x.m.kind === 'weekly');
    const xo = xm.filter((x) => x.open).length;
    const wo = wk.filter((x) => x.open).length;
    meta = {
      updated: api?.updated ?? null,
      stale: !!api?.stale,
      error: api?.error ?? null,
      summary: xm.length ? `${xo} of ${xm.length} Christmas markets open now` : `${wo} of ${wk.length} weekly markets open now`,
      stats: xm.length ? { 'Christmas markets open': xo, 'In season': xm.length, 'Weekly markets open': wo } : { 'Weekly markets open': wo, 'Weekly markets': wk.length },
      legend: [
        ...(xm.length ? [{ color: hex(GOLD), label: 'Christmas market, open (lit Christmas tree)', count: xo }, { color: TREE_GREEN, label: 'Christmas market, closed now (tree, lights off)', count: xm.length - xo }] : []),
        { color: hex(COPPER), label: 'Weekly market, open', count: wo },
        { color: '#7a5a48', label: 'Weekly market, closed', count: wk.length - wo },
      ],
    };
  }

  function onData(r: Api<MarketsData>) {
    api = r;
    if (r.data) { data = r.data; evalMinute = -1; }
    if (data) evaluate(clock());
    else meta = { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Markets unavailable' : 'Loading markets…' };
  }

  /** Fairy lights of all in-season trees in world coordinates, rebuilt only when the markets or the tree scale change.
   *  Open trees: one set per twinkle phase (animated by layer opacity alone); closed trees: one dim, static set. */
  function lightSets(): NonNullable<typeof lightCache> {
    const key = `${version}|${scale}`;
    if (lightCache?.key === key) return lightCache;
    const make = (pts: { lon: number; lat: number; p: [number, number, number]; c: number }[]): LightSet => {
      const pos = new Float32Array(pts.length * 3), col = new Uint8Array(pts.length * 4);
      const size = TREE_H * scale;
      pts.forEach((q, i) => {
        pos[i * 3] = q.lon + (q.p[0] * size) / (111_320 * Math.cos((q.lat * Math.PI) / 180));
        pos[i * 3 + 1] = q.lat + (q.p[1] * size) / 110_540;
        pos[i * 3 + 2] = q.p[2] * size;
        col.set([...LIGHT_COLORS[q.c], 255], i * 4);
      });
      return { length: pts.length, attributes: { getPosition: { value: pos, size: 3 }, getFillColor: { value: col, size: 4, normalized: true } } };
    };
    const groups: Parameters<typeof make>[0][] = Array.from({ length: LIGHT_GROUPS }, () => []);
    const closed: Parameters<typeof make>[0] = [];
    for (const it of xmasItems) {
      for (const l of lightLayout(it.seed)) {
        const q = { lon: it.m.lon, lat: it.m.lat, p: l.p, c: l.c };
        if (it.open) groups[l.g].push(q); else closed.push(q);
      }
    }
    lightCache = { key, open: groups.map(make), closed: make(closed), all: make(groups.flat()) };
    return lightCache;
  }

  const ctrl: LayerController = {
    id: 'markets',
    label: 'Markets',
    color: '#ffc85a',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      poller<MarketsData>('/api/feeds/city-markets', POLL_MS, onData);
      registerLabels(m, {
        id: 'markets', order: 1,
        candidates: () => {
          if (!ctrl.visible || !map) return [];
          const z = map.getZoom();
          if (z < 13.2) return [];
          const c = items.filter((it) => it.m.kind === 'xmas' || (z > 14.8 && it.open));
          c.sort((a, b) => (b.m.kind === 'xmas' ? 2 : 0) + (b.open ? 1 : 0) - ((a.m.kind === 'xmas' ? 2 : 0) + (a.open ? 1 : 0)));
          return c.map((it) => ({ key: it.m.id, lon: it.m.lon, lat: it.m.lat, z: labelZ(it), text: it.m.name, size: it.m.kind === 'xmas' ? 12.5 : 11 }));
        },
        onResult: (keys) => { labelItems = items.filter((it) => keys.has(it.m.id)); },
      });
      setInterval(() => evaluate(clock()), 20_000);
    },
    setVisible(v) { ctrl.visible = v; requestLabels(); },
    meta: () => meta,
    deckLayers(wallMs) {
      if (!data || !ctrl.visible || !map) return [];
      const nowMs = wallMs + devShift;
      evaluate(nowMs);
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const copper = dark ? COPPER : COPPER_DAY;
      const shown = z < 11.3 ? [] : weeklyItems; // weekly markets appear from district scale
      // same array while nothing changed (a new array each frame makes deck.gl rebuild the beam attributes)
      if (beamCache.src !== shown) beamCache = { src: shown, data: shown.filter((x) => x.h > 0) };
      const beams = beamCache.data;
      const t = nowMs / 1000;
      const breathe = 0.5 + 0.5 * Math.sin(t * 1.6);
      const layers: Layer[] = [];
      scale = treeScale(z);
      const size = TREE_H * scale; // tree height in metres right now

      // ---------- Christmas markets: big lit Christmas trees ----------
      if (xmasItems.length) {
        // warm glow on the ground under open trees (three additive discs fake a soft falloff), a faint one when closed
        [[1.3, 0.16], [0.75, 0.32], [0.4, 0.6]].forEach(([k, a], ring) => {
          layers.push(new ScatterplotLayer<Item>({
            id: `markets-tree-glow-${ring}`, data: xmasItems,
            getPosition: (it) => [it.m.lon, it.m.lat],
            getRadius: (it) => (it.open ? 0.85 : 0.5), radiusUnits: 'meters', radiusScale: size * k * (0.94 + 0.12 * breathe),
            radiusMinPixels: 4 * k,
            getFillColor: (it) => (it.open ? (dark ? [255, 190, 90, 80] : [255, 210, 120, 34]) : dark ? [200, 150, 90, 16] : [0, 0, 0, 0]) as RGBA,
            opacity: a * (0.85 + 0.15 * breathe),
            parameters: blend,
            updateTriggers: { getFillColor: [version, dark], getRadius: version },
          }));
        });
        // the tree: green by day, a dark silhouette lit warm by its own lights at night
        layers.push(new SimpleMeshLayer<Item>({
          id: 'markets-tree', mesh: (z < TREE_LOD_Z ? TREE_LO : TREE_MESH) as any, data: xmasItems,
          getPosition: (it) => [it.m.lon, it.m.lat, 0],
          getOrientation: (it) => [0, it.seed * 360, 0],
          getColor: (it) => (it.m.id === selected ? [255, 255, 235, 255] : !dark ? [255, 255, 255, 255] : it.open ? [185, 178, 150, 255] : [150, 165, 168, 255]) as RGBA,
          sizeScale: size, material: false,
          pickable: true, autoHighlight: true, highlightColor: [255, 240, 200, 90],
          updateTriggers: { getColor: [version, dark, selected] },
        }));
        layers.push(new SimpleMeshLayer<Item>({
          id: 'markets-star', mesh: STAR_MESH as any, data: xmasItems,
          getPosition: (it) => [it.m.lon, it.m.lat, 0],
          getOrientation: (it) => [0, it.seed * 360, 0],
          getColor: (it) => (it.open || !dark ? [255, 255, 255, 255] : [230, 200, 140, 255]) as RGBA,
          sizeScale: size, material: false, pickable: true,
          updateTriggers: { getColor: [version, dark] },
        }));
        // star halo (additive at night; a soft gold disc by day)
        layers.push(new ScatterplotLayer<Item>({
          id: 'markets-star-halo', data: xmasItems,
          getPosition: (it) => [it.m.lon, it.m.lat, STAR_Z * size],
          getRadius: (it) => (it.open ? 0.085 : 0.055), radiusUnits: 'meters', billboard: true, radiusScale: size * (0.9 + 0.2 * breathe),
          radiusMinPixels: 5, radiusMaxPixels: 46,
          getFillColor: (it) => (dark ? (it.open ? [255, 220, 120, 150] : [255, 200, 110, 95]) : it.open ? [255, 225, 120, 90] : [255, 225, 140, 50]) as RGBA,
          parameters: (dark ? ADDITIVE : NO_DEPTH) as any,
          updateTriggers: { getRadius: version, getFillColor: [version, dark] },
        }));
        // fairy lights: twinkle by opacity per phase group (no per-frame attribute work)
        const L = lightSets();
        const lightR = 0.013 * size;
        const lightParams = (dark ? ADDITIVE : { depthWriteEnabled: false }) as any;
        if (dark) {
          layers.push(new ScatterplotLayer({
            id: 'markets-lights-halo', data: L.all as any,
            billboard: true, radiusUnits: 'meters', getRadius: lightR * 2.8, radiusMinPixels: 3.5, radiusMaxPixels: 16,
            opacity: 0.2 + 0.06 * breathe,
            parameters: ADDITIVE as any,
          }));
        }
        L.open.forEach((set, g) => {
          const tw = 0.5 + 0.5 * Math.sin(t * (2.1 + 0.7 * g) + g * 2.1);
          layers.push(new ScatterplotLayer({
            id: `markets-lights-${g}`, data: set as any,
            billboard: true, radiusUnits: 'meters', getRadius: lightR, radiusMinPixels: 1.8, radiusMaxPixels: 6.5,
            opacity: dark ? 0.35 + 0.65 * tw : 0.6 + 0.35 * tw,
            parameters: lightParams,
          }));
        });
        if (dark && L.closed.length) {
          layers.push(new ScatterplotLayer({
            id: 'markets-lights-closed', data: L.closed as any,
            billboard: true, radiusUnits: 'meters', getRadius: lightR * 0.8, radiusMinPixels: 1, radiusMaxPixels: 3.5,
            opacity: 0.4,
            parameters: ADDITIVE as any,
          }));
        }
      }

      // ---------- weekly markets: copper beacons ----------
      // ground glow: three concentric additive discs fake a soft radial falloff; breathing via uniforms only
      [[1, 0.35], [0.62, 0.55], [0.3, 0.9]].forEach(([k, a], ring) => {
        layers.push(new ScatterplotLayer<Item>({
          id: `markets-glow-${ring}`, data: shown,
          getPosition: (it) => [it.m.lon, it.m.lat],
          getRadius: (it) => (it.open ? 40 : 16),
          radiusUnits: 'meters', radiusMinPixels: 3 * k, radiusMaxPixels: 80 * k,
          radiusScale: k * (0.92 + 0.16 * breathe),
          getFillColor: (it) => [...copper, it.open ? (dark ? 60 : 50) : dark ? 22 : 26] as RGBA,
          opacity: a * (0.8 + 0.2 * breathe),
          parameters: blend,
          updateTriggers: { getFillColor: [version, dark], getRadius: version },
        }));
      });
      // light beams: bright at the ground, fading to nothing at the top (straight "arcs" with a colour gradient)
      layers.push(new ArcLayer<Item>({
        id: 'markets-beams', data: beams,
        getSourcePosition: (it) => [it.m.lon, it.m.lat, 0],
        getTargetPosition: (it) => [it.m.lon + BEAM_EPS, it.m.lat, it.h * 1.25],
        getSourceColor: (it) => [...copper, it.open ? 255 : 120] as RGBA,
        getTargetColor: () => [...copper, 0] as RGBA,
        getHeight: 0, greatCircle: false,
        getWidth: 2, widthUnits: 'pixels',
        parameters: blend,
        updateTriggers: { getSourceColor: [version, dark], getTargetColor: [version, dark], getTargetPosition: version },
      }));
      layers.push(new ArcLayer<Item>({
        id: 'markets-beams-soft', data: beams,
        getSourcePosition: (it) => [it.m.lon, it.m.lat, 0],
        getTargetPosition: (it) => [it.m.lon + BEAM_EPS, it.m.lat, it.h * 0.7],
        getSourceColor: (it) => [...copper, it.open ? 80 : 30] as RGBA,
        getTargetColor: () => [...copper, 0] as RGBA,
        getHeight: 0, greatCircle: false,
        getWidth: (it) => (it.open ? 12 : 6), widthUnits: 'pixels',
        opacity: 0.8 + 0.2 * breathe,
        parameters: blend,
        updateTriggers: { getSourceColor: [version, dark], getTargetColor: [version, dark], getTargetPosition: version, getWidth: version },
      }));
      // beacon heads and bases (pickable)
      layers.push(new ScatterplotLayer<Item>({
        id: 'markets-base', data: shown,
        getPosition: (it) => [it.m.lon, it.m.lat, it.h],
        getRadius: 5, radiusUnits: 'meters',
        radiusMinPixels: 3.5, radiusMaxPixels: 9,
        getFillColor: (it) => {
          if (it.m.id === selected) return [255, 255, 255, 255];
          return it.open ? [...(dark ? [255, 240, 200] as RGB : copper), 255] as RGBA : [...copper.map((v) => v * (dark ? 0.55 : 0.8)) as RGB, dark ? 200 : 170] as RGBA;
        },
        stroked: !dark, getLineColor: [255, 255, 255, 230], lineWidthMinPixels: 1,
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 160],
        opacity: 1,
        parameters: NO_DEPTH,
        updateTriggers: { getFillColor: [version, dark, selected], getPosition: version },
      }));
      // selection ring
      const sel = selected ? byKey.get(selected) : undefined;
      if (sel) {
        const xm = sel.m.kind === 'xmas';
        layers.push(new ScatterplotLayer<Item>({
          id: 'markets-selected', data: [sel],
          getPosition: (it) => [it.m.lon, it.m.lat],
          getRadius: xm ? 0.45 * size : 30, radiusUnits: 'meters', radiusMinPixels: 12,
          filled: false, stroked: true, getLineColor: dark ? [255, 255, 255, 235] : [40, 30, 10, 230], lineWidthMinPixels: 2,
          parameters: NO_DEPTH,
          updateTriggers: { getRadius: size },
        }));
      }
      // names: Christmas markets from neighbourhood scale (above the star), weekly markets close in
      const labelA = smooth((z - 13.2) / 0.8);
      if (labelA > 0.01 && labelItems.length) {
        layers.push(new TextLayer<Item>({
          id: 'markets-labels', data: labelItems,
          getPosition: (it) => [it.m.lon, it.m.lat, labelZ(it)],
          getText: (it) => it.m.name,
          getSize: (it) => (it.m.kind === 'xmas' ? 12.5 : 11), sizeUnits: 'pixels',
          getPixelOffset: [0, -12],
          getColor: (it) => (it.open ? (dark ? [255, 232, 180, 245] : [120, 76, 6, 255]) : dark ? [210, 190, 160, 150] : [110, 90, 60, 190]) as RGBA,
          fontFamily: FONT, fontWeight: 600, characterSet: 'auto',
          outlineWidth: 2, outlineColor: dark ? [12, 10, 6, 220] : [255, 255, 255, 230],
          fontSettings: { sdf: true, buffer: 4 },
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          opacity: labelA,
          parameters: ON_TOP,
          updateTriggers: { getColor: [version, dark], getPosition: [version, scale] },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (!PICK_IDS.has(info.layer?.id ?? '') || !info.object || !data) return null;
      const it = info.object as Item;
      const m = it.m;
      const d = data;
      const k = m.id;
      return {
        kind: 'other',
        key: k,
        title: m.name,
        get subtitle() {
          const now = clock();
          return `${m.kind === 'xmas' ? 'Christmas market' : 'Weekly market'} · ${statusText(state(it, now), now)}`;
        },
        color: hex(m.kind === 'xmas' ? GOLD : COPPER),
        basis: 'scheduled', // published dates and opening hours
        get fields() {
          const now = clock();
          const rows: [string, string][] = [];
          if (m.from && m.to) rows.push(['Dates', m.from === m.to ? fmtDate(m.from) : `${fmtDate(m.from)} – ${fmtDate(m.to)}`]);
          const today = todayText(d.hours.iv[it.i], d.hours, now);
          rows.push(['Today', today ?? (m.hours ? 'see opening hours' : 'no hours published')]);
          if (m.hours) rows.push(['Opening hours', m.hours]);
          if (m.district) rows.push(['District', m.district]);
          if (m.address) rows.push(['Address', m.address]);
          if (m.www) rows.push(['Website', m.www]);
          if (m.notes) rows.push(['About', m.notes]);
          rows.push(['Source', m.kind === 'xmas' ? 'berlin.de, Senatsverwaltung für Wirtschaft, Energie und Betriebe (CC BY)' : '© OpenStreetMap contributors (ODbL)']);
          return rows;
        },
        position: () => { const cur = byKey.get(k); return cur ? [cur.m.lon, cur.m.lat] : null; },
      };
    },
    setSelected(k) { selected = k; },
  };
  return ctrl;
}
