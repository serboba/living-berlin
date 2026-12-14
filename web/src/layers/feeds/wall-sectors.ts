// The four sectors of Berlin, 1945–1990, and the border crossings of 1961–1989 (payload part `divided` of
// /api/feeds/berlin-wall; server: feeds/_sectors.ts). Sectors are merged on the server from Geoportal Berlin's official
// ALKIS Ortsteile, grouped into the pre-2001 boroughs the sector boundaries followed. Off by default; part of the
// "Divided Berlin" view (ui/divided.ts).
// Look: flat, muted fills on the ground (under buildings and vehicles), a thin border per sector, faint old-borough
// boundaries from z11.5, large letter-spaced sector labels at z9.5–13.5 ("AMERICAN SECTOR", "SECTEUR FRANÇAIS",
// "СОВЕТСКИЙ СЕКТОР"), old-borough names from z12. Crossings: white diamonds with a dark rim and names from z12.
import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, NearbyItem, Selection } from '../../core/types.ts';
import type { WallData } from '../../../../server/src/feeds/berlin-wall.ts';
import type { Crossing, DividedData, OldDistrict, Sector, SectorId } from '../../../../server/src/feeds/_sectors.ts';
import { FONT, NO_DEPTH, ON_TOP, hex, isDark, smooth, type Api, type RGB, type RGBA } from './_city.ts';
import { wallData } from './_wall-data.ts';
import { dividedView } from '../../ui/divided.ts';

/** Muted sector colours (day, night): blue-grey US, sage UK, dusty violet France, brick Soviet. */
export const SECTOR_COL: Record<SectorId, { day: RGB; night: RGB }> = {
  us: { day: [70, 110, 170], night: [120, 165, 235] },
  uk: { day: [70, 140, 100], night: [120, 205, 150] },
  fr: { day: [130, 95, 170], night: [185, 150, 235] },
  su: { day: [175, 75, 60], night: [240, 130, 110] },
};
const KX = 111_320 * Math.cos(52.5 * Math.PI / 180), KY = 111_320;
const toPath = (r: number[]): [number, number][] => { const o: [number, number][] = []; for (let i = 0; i + 1 < r.length; i += 2) o.push([r[i], r[i + 1]]); return o; };
const prettyUrl = (u: string) => { try { return decodeURI(u); } catch { return u; } };

interface Fill { s: Sector; rings: [number, number][][] }
interface Edge { id: SectorId; path: [number, number][]; district?: boolean }

function pointInRing(x: number, y: number, r: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export default function createSectorsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let data: DividedData | null = null;
  let fills: Fill[] = [];
  let edges: Edge[] = [];
  let sectorEdges: Edge[] = [];
  let districtShapes: { d: OldDistrict; rings: [number, number][][] }[] = [];
  let selected: string | null = null;
  let loading = false;
  let builtAt = 0;
  let meta: LayerMeta = { updated: null, stale: false, summary: 'American, British, French and Soviet sectors · switch on to load' };
  const dash = new PathStyleExtension({ dash: true });

  function onData(r: Api<WallData>) {
    const d = r.data?.divided ?? null;
    if (d && r.data!.builtAt !== builtAt) {
      builtAt = r.data!.builtAt;
      data = d;
      fills = d.sectors.flatMap((s) => s.polygons.map((p) => ({ s, rings: p.map(toPath) })));
      edges = [
        ...d.districts.flatMap((x) => x.polygons.map((p) => ({ id: x.sector, path: toPath(p[0]), district: true }))),
        ...d.sectors.flatMap((s) => s.polygons.map((p) => ({ id: s.id, path: toPath(p[0]) }))),
      ];
      sectorEdges = edges.filter((e) => !e.district);
      districtShapes = d.districts.map((x) => ({ d: x, rings: x.polygons.map((p) => toPath(p[0])) }));
    }
    meta = data
      ? {
          updated: r.updated, stale: r.stale, error: r.error,
          summary: `4 sectors, 1945–1990 · ${data.crossings.length} border crossings`,
          stats: { Sectors: 4, Crossings: data.crossings.length },
          legend: [
            ...data.sectors.map((s) => ({ color: hex(SECTOR_COL[s.id].night), label: `${s.name} (${s.power}) · ${Math.round(s.km2)} km²` })),
            { color: '#ffffff', label: 'Border crossing 1961–1989', count: data.crossings.length },
          ],
        }
      : { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Sector data unavailable' : r.data ? 'No sector data in this build yet' : 'Loading the sectors…' };
  }
  function load() {
    if (loading) return;
    loading = true;
    meta = { ...meta, summary: 'Loading the sectors…' };
    wallData(onData);
  }

  const col = (id: SectorId, dark: boolean) => (dark ? SECTOR_COL[id].night : SECTOR_COL[id].day);
  const districtAt = (lon: number, lat: number) => districtShapes.find((x) => x.rings.some((r) => pointInRing(lon, lat, r)))?.d ?? null;

  function sectorSelection(s: Sector, at: [number, number]): Selection {
    const d = data!;
    const here = districtAt(at[0], at[1]);
    const about = d.about[s.id === 'su' ? 'en:East Berlin' : 'en:West Berlin'];
    const notes = d.notes.filter((n) => (s.id === 'uk' && /Staaken/.test(n)) || (s.id === 'us' && /Steinstücken/.test(n)) || (s.id === 'su' && /Lenné|Staaken/.test(n)) || /Smaller exclaves/.test(n));
    const fields: [string, string][] = [];
    if (here) fields.push(['Here', `${here.name} (one of Berlin’s 20 boroughs before 2001)`]);
    fields.push(['Occupying power', s.power]);
    fields.push(['Held', s.held]);
    fields.push(['Boroughs', s.districts.join(', ')]);
    fields.push(['Area', `${s.km2.toLocaleString('en')} km² (from today’s official locality boundaries)`]);
    fields.push(['History', s.facts]);
    if (about) fields.push([s.id === 'su' ? 'East Berlin' : 'West Berlin', about.extract]);
    for (const n of notes) fields.push(['Note', n]);
    fields.push(['How it is drawn', `Today’s ${d.source.ortsteile} official localities (Ortsteile) grouped into the pre-2001 boroughs the sector boundaries followed; the West sectors’ outer edge follows the 1989 border to within ${d.check.medianM} m (median), ${d.check.within100} % within 100 m`]);
    if (about) fields.push(['Wikipedia', prettyUrl(about.url)]);
    fields.push(['Source', 'Boundaries: Geoportal Berlin, ALKIS Ortsteile (dl-de/zero-2.0)' + (about ? '; text: Wikipedia (CC BY-SA 4.0)' : '')]);
    return {
      kind: 'other', key: `sector:${s.id}`, title: s.name, subtitle: `${s.power} · ${s.held}`,
      color: hex(SECTOR_COL[s.id].night), fields, basis: 'scheduled', position: () => at,
      actions: [{ label: 'Divided Berlin view', get pressed() { return dividedView.active(); }, run: () => dividedView.toggle() }],
    };
  }

  function crossingSelection(c: Crossing): Selection {
    const fields: [string, string][] = [['Who could cross', c.who], ['How', c.mode], ['Between', c.between], ['Opened', c.opened], ['Closed', c.closed]];
    if (c.note) fields.push(['Note', c.note]);
    if (c.extract) fields.push(['About', c.extract]);
    fields.push(['Position', c.posSource]);
    if (c.wiki) fields.push(['Wikipedia', prettyUrl(c.wiki)]);
    fields.push(['Source', 'Facts: Wikipedia, “Berlin border crossings” (CC BY-SA 4.0); position: ' + (c.posSource.startsWith('Wikidata') ? 'Wikidata (CC0)' : 'OpenStreetMap (ODbL) and Geoportal Berlin')]);
    return {
      kind: 'other', key: `crossing:${c.id}`, title: c.name, subtitle: 'Border crossing, 1961–1989', color: '#ffffff', fields, basis: 'scheduled',
      position: () => [c.lon, c.lat],
    };
  }

  const ctrl: LayerController = {
    id: 'wallsectors',
    label: 'Sectors 1945–1990',
    color: '#8fa5d6',
    group: 'City',
    visible: false,
    start(m) { map = m; if (ctrl.visible) load(); },
    setVisible(v) { ctrl.visible = v; if (v) load(); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!data || !ctrl.visible || !map) return [];
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const fillA = (dark ? 34 : 40) * (1 - 0.5 * smooth((z - 13) / 2));
      const layers: Layer[] = [
        new SolidPolygonLayer<Fill>({
          id: 'sectors-fill', data: fills, getPolygon: (d) => d.rings as any,
          getFillColor: (d) => [...col(d.s.id, dark), d.s.id === selected?.slice(7) ? fillA * 1.8 : fillA] as RGBA,
          // pickable zoomed out only: zoomed in, a tap near a point should not land on the sector under it
          pickable: z < 13.5,
          parameters: NO_DEPTH as any,
          updateTriggers: { getFillColor: [dark, selected, Math.round(fillA)] },
        }),
        new PathLayer<Edge>({
          // old-borough lines only from z11.5
          id: 'sectors-edges', data: z < 11.5 ? sectorEdges : edges, getPath: (d: Edge) => d.path as any,
          getColor: (d: Edge) => (d.district ? [...col(d.id, dark), dark ? 70 : 80] : [...col(d.id, dark), dark ? 200 : 210]) as RGBA,
          getWidth: (d: Edge) => (d.district ? 1 : 2), widthUnits: 'pixels',
          getDashArray: (d: Edge) => (d.district ? [4, 3] : [0, 0]), dashJustified: true, extensions: [dash],
          parameters: NO_DEPTH as any,
          updateTriggers: { getColor: dark },
        } as any),
      ];
      // big sector labels
      const so = smooth((14 - z) / 0.8) * smooth((z - 9.2) / 0.5);
      if (so > 0.01) {
        layers.push(new TextLayer<Sector>({
          id: 'sectors-labels', data: data.sectors,
          getPosition: (s: Sector) => s.at, getText: (s: Sector) => s.label,
          getSize: Math.max(13, Math.min(28, 13 + (z - 10) * 5.5)), sizeUnits: 'pixels',
          getColor: (s: Sector) => [...(dark ? col(s.id, true) : col(s.id, false).map((v) => v * 0.8) as RGB), 235] as RGBA,
          fontFamily: FONT, fontWeight: 700, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'center',
          outlineWidth: 3, outlineColor: dark ? [8, 10, 18, 220] : [255, 255, 255, 230], fontSettings: { sdf: true, buffer: 6 },
          maxWidth: 14, wordBreak: 'break-word', lineHeight: 1.15,
          pickable: true, opacity: so, parameters: ON_TOP as any,
          updateTriggers: { getColor: dark },
        } as any));
      }
      // old borough names
      const dO = smooth((z - 11.8) / 0.6) * smooth((15.5 - z) / 0.6);
      if (dO > 0.01) {
        layers.push(new TextLayer<OldDistrict>({
          id: 'sectors-districts', data: data.districts,
          getPosition: (d) => d.at, getText: (d) => d.name.toUpperCase(),
          getSize: 11, sizeUnits: 'pixels',
          getColor: (d) => [...(dark ? col(d.sector, true) : col(d.sector, false).map((v) => v * 0.8) as RGB), 190] as RGBA,
          fontFamily: FONT, fontWeight: 600, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'center',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 200] : [255, 255, 255, 220], fontSettings: { sdf: true, buffer: 4 },
          opacity: dO * (z < 13.5 ? 0.85 : 0.6), parameters: ON_TOP as any,
          updateTriggers: { getColor: dark },
        }));
      }
      // crossings
      layers.push(new ScatterplotLayer<Crossing>({
        id: 'sectors-crossings', data: data.crossings,
        getPosition: (c) => [c.lon, c.lat, 6],
        getRadius: (c) => (`crossing:${c.id}` === selected ? 9 : 6.5), radiusUnits: 'pixels',
        getFillColor: dark ? [255, 255, 255, 245] : [255, 255, 255, 255], stroked: true,
        getLineColor: dark ? [12, 14, 22, 255] : [40, 44, 56, 255], getLineWidth: 2.2, lineWidthUnits: 'pixels',
        pickable: true, autoHighlight: true, highlightColor: [255, 92, 178, 220],
        opacity: smooth((z - 9.6) / 0.6), parameters: ON_TOP as any,
        updateTriggers: { getRadius: selected },
      }));
      if (z >= 11.8) {
        layers.push(new TextLayer<Crossing>({
          id: 'sectors-crossing-labels', data: data.crossings,
          getPosition: (c) => [c.lon, c.lat, 6], getText: (c) => c.name,
          getSize: 12, sizeUnits: 'pixels', getPixelOffset: [0, -13],
          getColor: dark ? [255, 255, 255, 240] : [30, 34, 46, 255],
          fontFamily: FONT, fontWeight: 650, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 230] : [255, 255, 255, 240], fontSettings: { sdf: true, buffer: 4 },
          opacity: smooth((z - 11.8) / 0.5), parameters: ON_TOP as any,
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if (!data) return null;
      if (id === 'sectors-crossings' && info.object) return crossingSelection(info.object as Crossing);
      const c = info.coordinate as number[] | undefined;
      if (id === 'sectors-fill' && info.object) { const f = info.object as Fill; return sectorSelection(f.s, c ? [c[0], c[1]] : f.s.at); }
      if (id === 'sectors-labels' && info.object) { const s = info.object as Sector; return sectorSelection(s, s.at); }
      return null;
    },
    setSelected(k) { selected = k && (k.startsWith('sector:') || k.startsWith('crossing:')) ? k : null; },
    nearby(lon, lat, limit): NearbyItem[] {
      if (!data) return [];
      return data.crossings
        .map((c) => ({ c, d: Math.hypot((c.lon - lon) * KX, (c.lat - lat) * KY) }))
        .filter((x) => x.d < 3000).sort((a, b) => a.d - b.d).slice(0, limit)
        .map(({ c, d }) => ({ key: `crossing:${c.id}`, title: c.name, detail: 'Border crossing 1961–1989', lon: c.lon, lat: c.lat, dist: Math.round(d), color: '#ffffff', blurb: c.who, select: () => crossingSelection(c) }));
    },
  };
  return ctrl;
}
