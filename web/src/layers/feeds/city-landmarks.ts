// Landmarks: ~200 notable places from Wikidata with their Wikipedia lead paragraph (/api/feeds/wikidata-landmarks).
// Each is a thin vertical light beam whose height reflects prominence (number of Wikipedia language editions), with a
// bright point at the top; names appear with zoom, most famous first. Click → Wikipedia extract.
import { ArcLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { ADDITIVE, FONT, NO_DEPTH, ON_TOP, registerLabels, requestLabels, hex, isDark, poller, BEAM_EPS, smooth, type Api, type RGB, type RGBA } from './_city.ts';

type Kind = 'museum' | 'church' | 'memorial' | 'park' | 'square' | 'venue' | 'bridge' | 'building';
interface Landmark {
  id: string; name: string; lon: number; lat: number; sitelinks: number; kind: Kind;
  description: string | null; extract: string | null; wiki: string | null; lang: 'en' | 'de' | null;
  photo?: Photo | null; website?: string | null;
}
/** Wikimedia Commons main image (Wikidata P18), freely licensed; see server/src/feeds/_commons.ts. */
interface Photo { url: string; w: number; h: number; page: string; author: string; license: string; licenseUrl: string | null }
interface LandmarksData { builtAt: number; landmarks: Landmark[] }
interface Item { l: Landmark; h: number; rank: number; tw: number }

const POLL_MS = 60 * 60_000;
const KINDS: Record<Kind, { label: string; night: RGB; day: RGB }> = {
  museum: { label: 'Museums', night: [255, 214, 150], day: [176, 110, 20] },
  church: { label: 'Churches & places of worship', night: [206, 186, 255], day: [110, 80, 190] },
  memorial: { label: 'Monuments & memorials', night: [236, 242, 255], day: [70, 80, 110] },
  park: { label: 'Parks & zoos', night: [150, 240, 190], day: [30, 140, 80] },
  square: { label: 'Squares & streets', night: [255, 232, 196], day: [150, 100, 50] },
  venue: { label: 'Stadiums & arenas', night: [140, 220, 255], day: [20, 110, 170] },
  bridge: { label: 'Bridges', night: [160, 205, 255], day: [40, 90, 170] },
  building: { label: 'Buildings & sights', night: [196, 224, 255], day: [50, 80, 140] },
};

const prettyUrl = (u: string) => { try { return decodeURI(u); } catch { return u; } };
/**
 * Beams (and the names on top) shrink as the camera comes close: a 400 m beam reads as "famous" from district scale,
 * but at street scale its name would float far above the building. Quantised so attributes are rebuilt only a few
 * times while zooming, never per frame.
 */
const heightScale = (z: number) => Math.round((1 - 0.7 * Math.min(1, Math.max(0, (z - 14) / 2))) * 20) / 20;
const beamTop = (it: Item, hs: number) => Math.max(60, it.h * hs);
const labelSize = (it: Item) => (it.rank < 12 ? 14 : it.rank < 40 ? 12.5 : 11.5);

export default function createLandmarksLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api<LandmarksData> | null = null;
  let items: Item[] = [];
  let byKey = new Map<string, Item>();
  let version = 0;
  let selected: string | null = null;
  let labelItems: Item[] = [];
  let shownCache: { n: number; src: Item[]; data: Item[] } = { n: -1, src: [], data: [] };
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading landmarks…' };

  function onData(r: Api<LandmarksData>) {
    api = r;
    const ls = r.data?.landmarks;
    if (ls && ls.length && (!items.length || ls[0] !== items[0]?.l)) {
      const max = Math.max(...ls.map((l) => l.sitelinks));
      const min = Math.min(...ls.map((l) => l.sitelinks));
      items = [...ls].sort((a, b) => b.sitelinks - a.sitelinks).map((l, rank) => ({
        l, rank,
        h: 70 + 430 * Math.pow((l.sitelinks - min) / Math.max(1, max - min), 0.75),
        tw: (rank * 0.6180339) % 1,
      }));
      byKey = new Map(items.map((x) => [x.l.id, x]));
      requestLabels();
      version++;
    }
    const counts = new Map<Kind, number>();
    for (const it of items) counts.set(it.l.kind, (counts.get(it.l.kind) ?? 0) + 1);
    meta = items.length
      ? {
          updated: r.updated, stale: r.stale, error: r.error,
          summary: `${items.length} landmarks · tallest: ${items[0].l.name}`,
          stats: { Landmarks: items.length, Museums: counts.get('museum') ?? 0 },
          legend: (Object.keys(KINDS) as Kind[]).filter((k) => counts.get(k)).map((k) => ({ color: hex(KINDS[k].night), label: KINDS[k].label, count: counts.get(k) })),
        }
      : { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Landmarks unavailable' : 'Loading landmarks…' };
  }

  const ctrl: LayerController = {
    id: 'landmarks',
    label: 'Landmarks',
    color: '#c4e0ff',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      poller<LandmarksData>('/api/feeds/wikidata-landmarks', POLL_MS, onData);
      registerLabels(m, {
        id: 'landmarks', order: 0,
        candidates: () => {
          if (!ctrl.visible || !map) return [];
          const z = map.getZoom();
          const n = z < 12.2 ? 0 : z < 13 ? 12 : z < 14 ? 40 : items.length;
          return items.slice(0, n).map((it) => ({ key: it.l.id, lon: it.l.lon, lat: it.l.lat, z: beamTop(it, heightScale(z)), text: it.l.name, size: labelSize(it), strong: it.rank < 25 }));
        },
        onResult: (keys) => { labelItems = items.filter((it) => keys.has(it.l.id)); },
      });
    },
    setVisible(v) { ctrl.visible = v; requestLabels(); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!items.length || !ctrl.visible || !map) return [];
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const hs = heightScale(z);
      const col = (it: Item): RGB => (dark ? KINDS[it.l.kind].night : KINDS[it.l.kind].day);
      // how many are shown / labelled grows with zoom (most prominent first)
      const shown = z < 11 ? 40 : z < 12 ? 80 : items.length;
      // keep the same array while the count is unchanged (a new array each frame makes deck.gl rebuild attributes)
      if (shownCache.n !== shown || shownCache.src !== items) shownCache = { n: shown, src: items, data: shown >= items.length ? items : items.slice(0, shown) };
      const data = shownCache.data;
      const shimmer = 0.9 + 0.1 * Math.sin(nowMs / 1400);
      const layers: Layer[] = [
        new ArcLayer<Item>({
          id: 'landmarks-beams', data,
          getSourcePosition: (it) => [it.l.lon, it.l.lat, 0],
          getTargetPosition: (it) => [it.l.lon + BEAM_EPS, it.l.lat, beamTop(it, hs)],
          getSourceColor: (it) => [...col(it), it.l.id === selected ? 255 : dark ? 200 : 210] as RGBA,
          getTargetColor: (it) => [...col(it), dark ? 30 : 40] as RGBA,
          getHeight: 0, greatCircle: false,
          getWidth: (it) => (it.l.id === selected ? 3 : it.rank < 25 ? 1.8 : 1.2), widthUnits: 'pixels',
          opacity: shimmer,
          parameters: blend,
          updateTriggers: { getSourceColor: [version, dark, selected], getTargetColor: [version, dark], getWidth: [version, selected], getTargetPosition: [version, hs] },
        }),
        // a soft wider glow around the lower half of the beam
        new ArcLayer<Item>({
          id: 'landmarks-beams-glow', data,
          getSourcePosition: (it) => [it.l.lon, it.l.lat, 0],
          getTargetPosition: (it) => [it.l.lon + BEAM_EPS, it.l.lat, beamTop(it, hs) * 0.5],
          getSourceColor: (it) => [...col(it), dark ? 46 : 26] as RGBA,
          getTargetColor: (it) => [...col(it), 0] as RGBA,
          getHeight: 0, greatCircle: false,
          getWidth: (it) => (it.rank < 25 ? 8 : 5), widthUnits: 'pixels',
          parameters: blend,
          updateTriggers: { getSourceColor: [version, dark], getTargetColor: [version, dark], getTargetPosition: [version, hs] },
        }),
        // the light at the top of each beam (pickable), and a small footprint on the ground
        new ScatterplotLayer<Item>({
          id: 'landmarks-tops', data,
          getPosition: (it) => [it.l.lon, it.l.lat, beamTop(it, hs)],
          getRadius: (it) => (it.rank < 25 ? 2.6 : 1.9) + (it.l.kind === 'museum' ? 0.7 : 0), radiusUnits: 'pixels',
          getFillColor: (it) => (it.l.id === selected ? [255, 255, 255, 255] : dark ? [...col(it).map((v) => v + (255 - v) * 0.5) as RGB, 255] : [...col(it), 255]) as RGBA,
          stroked: !dark, getLineColor: [255, 255, 255, 230], lineWidthMinPixels: 0.8,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 220],
          parameters: dark ? (ADDITIVE as any) : NO_DEPTH,
          updateTriggers: { getFillColor: [version, dark, selected], getRadius: version, getPosition: [version, hs] },
        }),
        new ScatterplotLayer<Item>({
          id: 'landmarks-base', data,
          getPosition: (it) => [it.l.lon, it.l.lat],
          getRadius: (it) => (it.rank < 25 ? 22 : 14), radiusUnits: 'meters', radiusMinPixels: 2.5, radiusMaxPixels: 16,
          getFillColor: (it) => [...col(it), dark ? 60 : 50] as RGBA,
          stroked: true, getLineColor: (it) => [...col(it), dark ? 150 : 170] as RGBA, lineWidthMinPixels: 0.8,
          pickable: true,
          parameters: blend,
          updateTriggers: { getFillColor: [version, dark], getLineColor: [version, dark] },
        }),
      ];
      if (labelItems.length) {
        layers.push(new TextLayer<Item>({
          id: 'landmarks-labels', data: labelItems,
          getPosition: (it) => [it.l.lon, it.l.lat, beamTop(it, hs)],
          getText: (it) => it.l.name,
          getSize: labelSize, sizeUnits: 'pixels',
          getPixelOffset: [0, -9],
          getColor: (it) => (dark ? [...col(it).map((v) => v + (255 - v) * 0.4) as RGB, 240] : [...col(it).map((v) => v * 0.75) as RGB, 255]) as RGBA,
          fontFamily: FONT, fontWeight: 600, characterSet: 'auto',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 220] : [255, 255, 255, 235],
          fontSettings: { sdf: true, buffer: 4 },
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          opacity: smooth((z - 12.2) / 0.6),
          parameters: ON_TOP,
          updateTriggers: { getColor: [version, dark], getSize: version, getPosition: [version, hs] },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if ((id !== 'landmarks-tops' && id !== 'landmarks-base') || !info.object) return null;
      const it = info.object as Item;
      const l = it.l;
      const fields: [string, string][] = [];
      if (l.extract) fields.push(['About', l.extract]);
      fields.push(['Prominence', `#${it.rank + 1} in Berlin · ${l.sitelinks} Wikipedia language editions`]);
      if (l.website) fields.push(['Website', l.website]);
      if (l.wiki) fields.push(['Wikipedia', prettyUrl(l.wiki)]);
      fields.push(['Wikidata', `https://www.wikidata.org/wiki/${l.id}`]);
      fields.push(['Source', l.extract ? 'Text: Wikipedia (CC BY-SA 4.0); data: Wikidata (CC0)' : 'Wikidata (CC0)']);
      return {
        kind: 'other',
        key: l.id,
        title: l.name,
        subtitle: l.description ? l.description.charAt(0).toUpperCase() + l.description.slice(1) : KINDS[l.kind].label,
        color: hex(KINDS[l.kind].night),
        fields,
        photo: l.photo ? { ...l.photo, alt: `Photo of ${l.name}` } : null,
        position: () => (byKey.has(l.id) ? [l.lon, l.lat] : null),
      };
    },
    setSelected(k) { selected = k; },
    // "Near me" card: nearest landmarks with their Wikipedia lead, from the last poll
    nearby(lon, lat, limit) {
      const d = (x: number, y: number) => Math.round(Math.hypot((x - lon) * 67_800, (y - lat) * 111_320));
      return items.map((it) => ({ it, m: d(it.l.lon, it.l.lat) })).sort((a, b) => a.m - b.m).slice(0, limit).map(({ it, m }) => ({
        key: it.l.id, title: it.l.name, detail: it.l.description ? it.l.description.charAt(0).toUpperCase() + it.l.description.slice(1) : KINDS[it.l.kind].label,
        lon: it.l.lon, lat: it.l.lat, dist: m, color: hex(KINDS[it.l.kind].night), blurb: it.l.extract ?? undefined,
        select: () => ctrl.select!({ layer: { id: 'landmarks-tops' }, object: it } as unknown as PickingInfo),
      }));
    },
  };
  return ctrl;
}
