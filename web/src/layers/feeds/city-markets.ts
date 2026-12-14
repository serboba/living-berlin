// Markets: Christmas markets (berlin.de, seasonal) and weekly markets (OpenStreetMap), from /api/feeds/city-markets.
// Christmas markets in season are golden light beacons: a thin vertical beam fading upwards, a breathing glow on the
// ground and a slow drift of sparkles while the market is open right now; closed (or not today) they dim to a low ember.
// Weekly markets are smaller copper beacons that only light up during market hours. Outside the Christmas season the
// layer simply shows the weekly markets.
import { ArcLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { ADDITIVE, FONT, NO_DEPTH, ON_TOP, registerLabels, requestLabels, berlinDay, fmtDate, hex, isDark, poller, BEAM_EPS, smooth, stateAt, statusText, todayText, type Api, type Hours, type OpenState, type RGB, type RGBA } from './_city.ts';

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

const POLL_MS = 10 * 60_000;
const GOLD: RGB = [255, 200, 90];
const GOLD_DAY: RGB = [196, 132, 18];
const COPPER: RGB = [255, 150, 80];
const COPPER_DAY: RGB = [190, 96, 40];
const SPARKS = 22;

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; };
const frac = (x: number) => x - Math.floor(x);

export default function createMarketsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api<MarketsData> | null = null;
  let data: MarketsData | null = null;
  let items: Item[] = [];
  let openXmas: Item[] = [];
  let xmasItems: Item[] = [];
  let labelItems: Item[] = [];
  let beamCache: { src: Item[]; data: Item[] } = { src: [], data: [] };
  let byKey = new Map<string, Item>();
  let evalMinute = -1;
  let version = 0;
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading markets…' };
  const sparks: { pos: [number, number, number]; a: number; r: number }[] = [];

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
      const h = m.kind === 'xmas' ? (open ? 170 + 60 * seed : 46) : open ? 70 + 20 * seed : 0;
      out.push({ m, i, open, approx: s.approx, h, seed });
    });
    items = out;
    xmasItems = out.filter((x) => x.m.kind === 'xmas');
    openXmas = xmasItems.filter((x) => x.open);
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
        ...(xm.length ? [{ color: hex(GOLD), label: 'Christmas market, open', count: xo }, { color: '#8a6a3a', label: 'Christmas market, closed now', count: xm.length - xo }] : []),
        { color: hex(COPPER), label: 'Weekly market, open', count: wo },
        { color: '#7a5a48', label: 'Weekly market, closed', count: wk.length - wo },
      ],
    };
  }

  function onData(r: Api<MarketsData>) {
    api = r;
    if (r.data) { data = r.data; evalMinute = -1; }
    if (data) evaluate(Date.now());
    else meta = { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Markets unavailable' : 'Loading markets…' };
  }

  /** Sparkles rising around open Christmas markets: positions recomputed per frame (a few hundred points). */
  function updateSparks(nowMs: number) {
    sparks.length = 0;
    const t = nowMs / 1000;
    for (const it of openXmas) {
      for (let k = 0; k < SPARKS; k++) {
        const s = frac(it.seed * 97.13 + k * 0.6180339);
        const speed = 0.05 + 0.05 * frac(s * 13.7);
        const life = frac(t * speed + s);
        const ang = s * Math.PI * 2 + t * 0.25 * (k % 2 ? 1 : -1);
        const rad = (8 + 26 * frac(s * 7.3)) * (1 - 0.5 * life);
        const dLon = (rad * Math.cos(ang)) / (111_320 * Math.cos((it.m.lat * Math.PI) / 180));
        const dLat = (rad * Math.sin(ang)) / 110_540;
        const tw = 0.55 + 0.45 * Math.sin(t * (3 + 4 * frac(s * 3.1)) + k);
        sparks.push({ pos: [it.m.lon + dLon, it.m.lat + dLat, 4 + life * it.h * 0.8], a: Math.sin(Math.PI * life) * tw, r: 2.2 + 2 * frac(s * 5.9) });
      }
    }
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
          return c.map((it) => ({ key: it.m.id, lon: it.m.lon, lat: it.m.lat, z: it.h, text: it.m.name, size: it.m.kind === 'xmas' ? 12.5 : 11 }));
        },
        onResult: (keys) => { labelItems = items.filter((it) => keys.has(it.m.id)); },
      });
      setInterval(() => evaluate(Date.now()), 20_000);
    },
    setVisible(v) { ctrl.visible = v; requestLabels(); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!data || !ctrl.visible || !map) return [];
      evaluate(nowMs);
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const gold = dark ? GOLD : GOLD_DAY;
      const copper = dark ? COPPER : COPPER_DAY;
      const colorOf = (it: Item): RGB => (it.m.kind === 'xmas' ? gold : copper);
      const shown = z < 11.3 ? xmasItems : items; // weekly markets appear from district scale
      // same array while nothing changed (a new array each frame makes deck.gl rebuild the beam attributes)
      if (beamCache.src !== shown) beamCache = { src: shown, data: shown.filter((x) => x.h > 0) };
      const beams = beamCache.data;
      const t = nowMs / 1000;
      const breathe = 0.5 + 0.5 * Math.sin(t * 1.6);
      const layers: Layer[] = [];

      // ground glow: three concentric additive discs fake a soft radial falloff; breathing via uniforms only
      [[1, 0.35], [0.62, 0.55], [0.3, 0.9]].forEach(([k, a], ring) => {
        layers.push(new ScatterplotLayer<Item>({
          id: `markets-glow-${ring}`, data: shown,
          getPosition: (it) => [it.m.lon, it.m.lat],
          getRadius: (it) => (it.m.kind === 'xmas' ? (it.open ? 80 : 36) : it.open ? 40 : 16),
          radiusUnits: 'meters', radiusMinPixels: 3 * k, radiusMaxPixels: 80 * k,
          radiusScale: k * (0.92 + 0.16 * breathe),
          getFillColor: (it) => [...colorOf(it), it.open ? (dark ? 60 : 50) : dark ? 22 : 26] as RGBA,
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
        getSourceColor: (it) => [...colorOf(it), it.open ? 255 : 120] as RGBA,
        getTargetColor: (it) => [...colorOf(it), 0] as RGBA,
        getHeight: 0, greatCircle: false,
        getWidth: (it) => (it.m.kind === 'xmas' && it.open ? 3 : 2), widthUnits: 'pixels',
        parameters: blend,
        updateTriggers: { getSourceColor: [version, dark], getTargetColor: [version, dark], getTargetPosition: version, getWidth: version },
      }));
      layers.push(new ArcLayer<Item>({
        id: 'markets-beams-soft', data: beams,
        getSourcePosition: (it) => [it.m.lon, it.m.lat, 0],
        getTargetPosition: (it) => [it.m.lon + BEAM_EPS, it.m.lat, it.h * 0.7],
        getSourceColor: (it) => [...colorOf(it), it.open ? 80 : 30] as RGBA,
        getTargetColor: (it) => [...colorOf(it), 0] as RGBA,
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
        getRadius: (it) => (it.m.kind === 'xmas' ? 7 : 5), radiusUnits: 'meters',
        radiusMinPixels: 3.5, radiusMaxPixels: 9,
        getFillColor: (it) => {
          const c = colorOf(it);
          if (it.m.id === selected) return [255, 255, 255, 255];
          return it.open ? [...(dark ? [255, 240, 200] as RGB : c), 255] as RGBA : [...c.map((v) => v * (dark ? 0.55 : 0.8)) as RGB, dark ? 200 : 170] as RGBA;
        },
        stroked: !dark, getLineColor: [255, 255, 255, 230], lineWidthMinPixels: 1,
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 160],
        opacity: 1,
        parameters: NO_DEPTH,
        updateTriggers: { getFillColor: [version, dark, selected], getPosition: version, getRadius: version },
      }));
      // sparkles
      if (openXmas.length && z > 10.5) {
        updateSparks(nowMs);
        layers.push(new ScatterplotLayer<{ pos: [number, number, number]; a: number; r: number }>({
          id: 'markets-sparks', data: [...sparks],
          getPosition: (s) => s.pos,
          getRadius: (s) => s.r, radiusUnits: 'pixels',
          getFillColor: (s) => (dark ? [255, 236, 170, Math.round(255 * s.a)] : [200, 140, 20, Math.round(230 * s.a)]) as RGBA,
          opacity: smooth((z - 10.5) / 1.5),
          parameters: blend,
        }));
      }
      // selection ring
      const sel = selected ? byKey.get(selected) : undefined;
      if (sel) {
        layers.push(new ScatterplotLayer<Item>({
          id: 'markets-selected', data: [sel],
          getPosition: (it) => [it.m.lon, it.m.lat],
          getRadius: 30, radiusUnits: 'meters', radiusMinPixels: 12,
          filled: false, stroked: true, getLineColor: dark ? [255, 255, 255, 235] : [40, 30, 10, 230], lineWidthMinPixels: 2,
          parameters: NO_DEPTH,
        }));
      }
      // names: Christmas markets from neighbourhood scale, weekly markets close in
      const labelA = smooth((z - 13.2) / 0.8);
      if (labelA > 0.01 && labelItems.length) {
        layers.push(new TextLayer<Item>({
          id: 'markets-labels', data: labelItems,
          getPosition: (it) => [it.m.lon, it.m.lat, it.h],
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
          updateTriggers: { getColor: [version, dark], getPosition: version },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (info.layer?.id !== 'markets-base' || !info.object || !data) return null;
      const it = info.object as Item;
      const m = it.m;
      const d = data;
      const k = m.id;
      return {
        kind: 'other',
        key: k,
        title: m.name,
        get subtitle() {
          const now = Date.now();
          return `${m.kind === 'xmas' ? 'Christmas market' : 'Weekly market'} · ${statusText(state(it, now), now)}`;
        },
        color: hex(m.kind === 'xmas' ? GOLD : COPPER),
        basis: 'scheduled', // published dates and opening hours
        get fields() {
          const now = Date.now();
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
