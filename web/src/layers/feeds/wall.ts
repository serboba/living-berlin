// The Berlin Wall (1961–1989), where it stood in April 1989 (/api/feeds/berlin-wall: Geoportal Berlin's official
// course + memorials from OpenStreetMap, rebuilt weekly on the server). Off by default; loaded the first time it is
// switched on.
// Look ("where it stood"): a soft glowing band on the ground along the border wall and the wall itself as a translucent
// warm-white curtain with a signal-rose glowing top edge, a colour no transit line, road or other layer uses. Its height
// is EXAGGERATED so it reads at city scale: ×8 (≈ 29 m) up to zoom 12.5, easing to the real 3.6 m (the "Grenzmauer 75")
// at zoom 17; the card and legend say so. The inner wall on the East side is a fainter line, the former border strip a
// faint floor, the political border where it left the wall (rivers, mostly) dashed. The surviving pieces are another
// layer (wall-pieces.ts: solid concrete grey, "still there"). Memorial sites, watchtowers and memorials to the people
// killed at the Wall are points with a card (Wikipedia lead paragraph for the headline sites); remnant and watchtower
// dots are left to the Wall pieces layer while it is on. The line card has the "Divided Berlin" view switch.
import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, NearbyItem, Selection } from '../../core/types.ts';
import type { FlatLine, MemorialKind, WallData, WallMemorial } from '../../../../server/src/feeds/berlin-wall.ts';
import { ADDITIVE, FONT, NO_DEPTH, ON_TOP, hex, isDark, registerLabels, requestLabels, smooth, type Api, type RGB, type RGBA } from './_city.ts';
import { wallData, wallShared } from './_wall-data.ts';
import { dividedView } from '../../ui/divided.ts';

const WALL_H = 3.6; // m, the Grenzmauer 75 segments
/** Height exaggeration by zoom: ×8 up to z12.5, real height (×1) from z17, log-linear in between. Stepped (0.25) so the
 *  top-line positions are rebuilt only now and then. */
export function wallExaggeration(z: number): number {
  const t = Math.max(0, Math.min(1, (z - 12.5) / 4.5));
  return Math.max(1, Math.round(Math.pow(8, 1 - t) * 4) / 4);
}
/** The historic course: warm-white concrete, signal-rose top edge (no transit line, road or other layer uses it). */
const ROSE_NIGHT: RGB = [255, 92, 178], ROSE_DAY: RGB = [214, 28, 126];
const BODY_NIGHT: RGBA = [246, 238, 228, 120], BODY_DAY: RGBA = [250, 246, 238, 175];
const HALF_W = 0.6; // m, half the visual thickness of the extrusion (the real L-shaped segments are ~1.2 m at the base)
const KY = 111_320;
const KX = KY * Math.cos(52.5 * Math.PI / 180);

type LineKind = 'wall' | 'water' | 'inner' | 'border';
interface Line { kind: LineKind; path: [number, number][]; top?: [number, number, number][] }
interface Quad { poly: [number, number][] }

const KINDS: Record<MemorialKind, { label: string; plural: string; night: RGB; day: RGB }> = {
  site: { label: 'Memorial site / museum', plural: 'Memorial sites & museums', night: [255, 200, 110], day: [190, 110, 20] },
  remnant: { label: 'Surviving piece of the Wall', plural: 'Surviving pieces', night: [214, 220, 232], day: [90, 96, 110] },
  tower: { label: 'Watchtower / border post', plural: 'Watchtowers', night: [255, 150, 110], day: [190, 70, 40] },
  victims: { label: 'Memorial to those killed at the Wall', plural: 'Memorials to the dead', night: [255, 255, 255], day: [40, 44, 56] },
  memorial: { label: 'Memorial / information point', plural: 'Memorials & info points', night: [170, 196, 255], day: [60, 90, 170] },
};
const LINE_LABEL: Record<LineKind, string> = {
  wall: 'Border wall (the "front" wall, facing West Berlin)',
  water: 'Border in the water (no wall stood here)',
  inner: 'Inner wall or fence ("Hinterlandmauer", East Berlin side)',
  border: 'Political border, where it differed from the wall',
};

const toPath = (l: FlatLine): [number, number][] => {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < l.length; i += 2) out.push([l[i], l[i + 1]]);
  return out;
};
/** One thin rectangle per segment (robust on tight turns, unlike a single ribbon polygon). */
function quads(paths: [number, number][][]): Quad[] {
  const out: Quad[] = [];
  for (const p of paths) {
    for (let i = 1; i < p.length; i++) {
      const [x0, y0] = p[i - 1], [x1, y1] = p[i];
      const dx = (x1 - x0) * KX, dy = (y1 - y0) * KY;
      const len = Math.hypot(dx, dy);
      if (len < 0.3) continue;
      const nx = (-dy / len) * HALF_W / KX, ny = (dx / len) * HALF_W / KY;
      out.push({ poly: [[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]] });
    }
  }
  return out;
}
const distM = (lon1: number, lat1: number, lon2: number, lat2: number) => Math.hypot((lon2 - lon1) * KX, (lat2 - lat1) * KY);
const prettyUrl = (u: string) => { try { return decodeURI(u); } catch { return u; } };
const km = (x: number) => `${x.toLocaleString('en', { maximumFractionDigits: 0 })} km`;

export default function createWallLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api<WallData> | null = null;
  let data: WallData | null = null;
  let lines: Line[] = [];
  let walls: Quad[] = [];
  let strip: [number, number][][][] = [];
  let memorials: WallMemorial[] = [];
  let byId = new Map<string, WallMemorial>();
  let labelItems: WallMemorial[] = [];
  let selected: string | null = null;
  let version = 0;
  let loading = false;
  let topScale = 0;
  let meta: LayerMeta = { updated: null, stale: false, summary: 'Where the Wall stood in 1989 · switch on to load' };
  const dash = new PathStyleExtension({ dash: true });

  function onData(r: Api<WallData>) {
    api = r;
    if (r.data && r.data !== data && r.data.builtAt !== data?.builtAt) {
      data = r.data;
      const mk = (kind: LineKind, ls: FlatLine[]): Line[] => ls.map((l) => ({ kind, path: toPath(l) }));
      lines = [...mk('inner', data.inner), ...mk('border', data.border), ...mk('water', data.water), ...mk('wall', data.wall)];
      for (const l of lines) if (l.kind === 'wall') l.top = l.path.map(([x, y]) => [x, y, WALL_H + 0.05]);
      walls = quads(lines.filter((l) => l.kind === 'wall').map((l) => l.path));
      strip = data.strip.map((poly) => poly.map(toPath));
      // headline sites last, so they draw on top
      memorials = [...data.memorials].sort((a, b) => Number(a.major) - Number(b.major));
      byId = new Map(memorials.map((m) => [m.id, m]));
      version++;
      requestLabels();
    }
    const counts = new Map<MemorialKind, number>();
    for (const m of memorials) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
    meta = data
      ? {
          updated: r.updated, stale: r.stale, error: r.error,
          summary: `${km(data.stats.wallKm)} of wall in 1989 · ${memorials.length} memorials`,
          stats: { 'Wall (km)': Math.round(data.stats.wallKm), Memorials: memorials.length },
          legend: [
            { color: hex(ROSE_NIGHT), label: 'Border wall, April 1989 (height exaggerated, up to ×8)' },
            { color: '#9aa4b8', label: 'Inner wall / fence (East side)' },
            ...(Object.keys(KINDS) as MemorialKind[]).filter((k) => counts.get(k)).map((k) => ({ color: hex(KINDS[k].night), label: KINDS[k].plural, count: counts.get(k) })),
          ],
        }
      : { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Berlin Wall data unavailable' : 'Loading the Wall’s course…' };
  }

  function load() {
    if (loading) return;
    loading = true;
    meta = { ...meta, summary: 'Loading the Wall’s course…' };
    wallData(onData);
  }
  // While the Wall pieces layer is on it draws the remnants and towers itself; while the sectors layer is on, its crossing
  // markers stand for the memorials within 40 m of a crossing (otherwise a tap on Checkpoint Charlie opens the memorial,
  // not the crossing). Memoised so deck.gl keeps the same data array between frames.
  let shownKey = '';
  let shown: WallMemorial[] = [];
  const shownMemorials = () => {
    const key = `${version}|${wallShared.piecesVisible}|${wallShared.sectorsVisible}`;
    if (key !== shownKey) {
      shownKey = key;
      const cs = wallShared.sectorsVisible ? data?.divided?.crossings ?? [] : [];
      const atCrossing = (m: WallMemorial) => cs.some((c) => Math.hypot((c.lon - m.lon) * 67_800, (c.lat - m.lat) * 111_320) < 40);
      shown = memorials.filter((m) => !(wallShared.piecesVisible && (m.kind === 'remnant' || m.kind === 'tower')) && !atCrossing(m));
    }
    return shown;
  };

  const colOf = (m: WallMemorial, dark: boolean): RGB => (dark ? KINDS[m.kind].night : KINDS[m.kind].day);

  function memorialSelection(m: WallMemorial): Selection {
    const fields: [string, string][] = [];
    if (m.extract) fields.push(['About', m.extract]);
    if (m.nameEn && m.nameEn !== m.name) fields.push(['Name', m.name]);
    if (m.inscription) fields.push(['Inscription', m.inscription]);
    fields.push(['Where', m.dist <= 25 ? 'On the line of the 1989 border wall' : `${m.dist.toLocaleString('en')} m from the 1989 border wall`]);
    if (m.openingHours) fields.push(['Opening hours', m.openingHours]);
    if (m.website) fields.push(['Website', m.website]);
    if (m.wiki) fields.push(['Wikipedia', prettyUrl(m.wiki)]);
    const osmType = { n: 'node', w: 'way', r: 'relation' }[m.id[0]] ?? 'node';
    fields.push(['OpenStreetMap', `https://www.openstreetmap.org/${osmType}/${m.id.slice(1)}`]);
    fields.push(['Source', `© OpenStreetMap contributors (ODbL)${m.extract ? '; text: Wikipedia (CC BY-SA 4.0)' : ''}`]);
    return {
      kind: 'other', key: `wall:${m.id}`,
      title: m.nameEn ?? m.name,
      subtitle: `Berlin Wall · ${KINDS[m.kind].label}`,
      color: hex(KINDS[m.kind].night),
      fields,
      position: () => (byId.has(m.id) ? [m.lon, m.lat] : null),
    };
  }

  function lineSelection(l: Line, at: [number, number]): Selection | null {
    if (!data) return null;
    const fields: [string, string][] = [['Here', LINE_LABEL[l.kind]]];
    if (data.about) fields.push(['About', data.about.extract]);
    fields.push(['In 1989', `${km(data.stats.wallKm)} of border wall, ${km(data.stats.innerKm)} of inner wall or fence, as traced from aerial photos of 25 April 1989`]);
    if (data.about) fields.push(['Wikipedia', prettyUrl(data.about.url)]);
    fields.push(['Height', `Drawn ×${wallExaggeration(map?.getZoom() ?? 12)} taller than the real 3.6 m at this zoom (height exaggerated so it reads from afar; true height from zoom 17)`]);
    fields.push(['Divided Berlin', 'The switch below shows the four sectors, the border crossings, the surviving pieces and the 1953 aerial photos together']);
    fields.push(['Source', 'Course: Geoportal Berlin, “Verlauf der Berliner Mauer, 1989” (dl-de/zero-2.0)' + (data.about ? '; text: Wikipedia (CC BY-SA 4.0)' : '')]);
    return {
      kind: 'other', key: `wall-line:${at[0].toFixed(5)},${at[1].toFixed(5)}`,
      title: 'Berlin Wall',
      subtitle: '13 August 1961 – 9 November 1989',
      color: '#ff5cb2',
      fields,
      position: () => at,
      actions: [{ label: 'Divided Berlin view', get pressed() { return dividedView.active(); }, run: () => dividedView.toggle() }],
    };
  }

  const ctrl: LayerController = {
    id: 'wall',
    label: 'Berlin Wall',
    color: '#ff5cb2',
    group: 'City',
    visible: false,
    presets: [{ id: 'divided', label: 'Divided Berlin view', hint: 'Wall, sectors, crossings, surviving pieces and the 1953 aerial photos together; other layers dimmed', active: () => dividedView.active(), toggle: () => dividedView.toggle() }],
    start(m) {
      map = m;
      if (ctrl.visible) load();
      registerLabels(m, {
        id: 'wall', order: 1,
        candidates: () => {
          if (!ctrl.visible || !map || map.getZoom() < 13.2) return [];
          const z = map.getZoom();
          return shownMemorials().filter((x) => x.major || z >= 15.5).reverse().map((x) => ({ key: x.id, lon: x.lon, lat: x.lat, z: 0, text: x.nameEn ?? x.name, size: x.major ? 12.5 : 11 }));
        },
        onResult: (keys) => { labelItems = memorials.filter((x) => keys.has(x.id)); },
      });
    },
    setVisible(v) { ctrl.visible = v; if (v) load(); requestLabels(); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!data || !ctrl.visible || !map) return [];
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const breathe = 0.85 + 0.15 * Math.sin(nowMs / 2200);
      const near = smooth((z - 11.2) / 0.8); // the (exaggerated) 3D wall shows from city scale
      const ex = wallExaggeration(z);
      if (ex !== topScale) { topScale = ex; for (const l of lines) if (l.top) l.top = l.path.map(([x, y]) => [x, y, WALL_H * ex + 0.05]); }
      const glow: RGB = dark ? ROSE_NIGHT : ROSE_DAY;
      const layers: Layer[] = [
        // the former border strip: a faint floor
        new SolidPolygonLayer<[number, number][][]>({
          id: 'wall-strip', data: strip, getPolygon: (d) => d as any,
          getFillColor: dark ? [255, 214, 170, 16] : [150, 60, 40, 20],
          parameters: blend,
          updateTriggers: { getFillColor: dark },
        }),
        // the wide soft band along the wall
        new PathLayer<Line>({
          id: 'wall-band', data: lines.filter((l) => l.kind === 'wall'), getPath: (d) => d.path as any,
          getColor: [...glow, dark ? 40 : 34] as RGBA, getWidth: 46, widthUnits: 'meters', widthMinPixels: 5, widthMaxPixels: 60,
          capRounded: true, jointRounded: true, opacity: breathe,
          parameters: blend,
          updateTriggers: { getColor: dark },
        }),
        new PathLayer<Line>({
          id: 'wall-lines', data: lines, getPath: (d: Line) => d.path as any,
          getColor: (d: Line) => (d.kind === 'wall' ? [...glow, dark ? 220 : 210]
            : d.kind === 'inner' ? (dark ? [154, 164, 184, 120] : [90, 96, 112, 130])
            : d.kind === 'water' ? (dark ? [140, 200, 255, 160] : [40, 100, 170, 170])
            : (dark ? [255, 214, 170, 120] : [150, 60, 40, 130])) as RGBA,
          getWidth: (d: Line) => (d.kind === 'wall' ? 2.4 : 1.4), widthUnits: 'pixels',
          getDashArray: (d: Line) => (d.kind === 'border' || d.kind === 'water' ? [3, 2.5] : [0, 0]), dashJustified: true, extensions: [dash],
          capRounded: true, jointRounded: true,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 160],
          parameters: blend,
          updateTriggers: { getColor: [dark, version] },
        } as any),
      ];
      if (near > 0.01) {
        layers.push(
          // the wall itself, translucent warm-white concrete, height exaggerated by zoom (elevationScale: no rebuild)
          new SolidPolygonLayer<Quad>({
            id: 'wall-3d', data: walls, getPolygon: (d) => d.poly as any,
            extruded: true, getElevation: WALL_H, elevationScale: ex,
            getFillColor: dark ? BODY_NIGHT : BODY_DAY,
            material: { ambient: 0.75, diffuse: 0.5, shininess: 8, specularColor: [255, 240, 220] },
            opacity: near,
            parameters: { depthWriteEnabled: false } as any,
            updateTriggers: { getFillColor: dark },
          }),
          // the glowing signal-rose top edge
          new PathLayer<Line>({
            id: 'wall-top', data: lines.filter((l) => l.top), getPath: (d) => d.top as any,
            getColor: [...glow, 245] as RGBA, getWidth: 2.2, widthUnits: 'pixels',
            opacity: near, parameters: (dark ? { ...ADDITIVE } : { depthWriteEnabled: false }) as any,
            updateTriggers: { getColor: dark, getPath: topScale },
          }),
        );
      }
      layers.push(
        new ScatterplotLayer<WallMemorial>({
          id: 'wall-memorials', data: shownMemorials(),
          getPosition: (m) => [m.lon, m.lat, m.kind === 'tower' ? 8 : 4],
          getRadius: (m) => (m.id === selected ? 9 : m.major ? 6 : 3.6), radiusUnits: 'pixels',
          getFillColor: (m) => [...colOf(m, dark), m.id === selected ? 255 : 235] as RGBA,
          stroked: true, getLineColor: dark ? [12, 14, 22, 220] : [255, 255, 255, 240], lineWidthMinPixels: 1.2,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 220],
          opacity: smooth((z - 11.2) / 1),
          parameters: ON_TOP,
          updateTriggers: { getFillColor: [dark, selected, version], getRadius: [selected, version], getLineColor: dark },
        }),
      );
      if (labelItems.length) {
        layers.push(new TextLayer<WallMemorial>({
          id: 'wall-labels', data: labelItems,
          getPosition: (m) => [m.lon, m.lat, 4], getText: (m) => m.nameEn ?? m.name,
          getSize: (m) => (m.major ? 12.5 : 11), sizeUnits: 'pixels', getPixelOffset: [0, -10],
          getColor: (m) => (dark ? [...colOf(m, true), 240] : [...colOf(m, false).map((v) => v * 0.8) as RGB, 255]) as RGBA,
          fontFamily: FONT, fontWeight: 600, characterSet: 'auto',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 220] : [255, 255, 255, 235], fontSettings: { sdf: true, buffer: 4 },
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          opacity: smooth((z - 13.2) / 0.6),
          parameters: ON_TOP,
          updateTriggers: { getColor: [dark, version], getSize: version },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if (id === 'wall-memorials' && info.object) return memorialSelection(info.object as WallMemorial);
      if (id === 'wall-lines' && info.object) {
        const c = info.coordinate as number[] | undefined;
        const l = info.object as Line;
        return lineSelection(l, c ? [c[0], c[1]] : l.path[Math.floor(l.path.length / 2)]);
      }
      return null;
    },
    setSelected(k) { selected = k?.startsWith('wall:') ? k.slice(5) : null; },
    nearby(lon, lat, limit): NearbyItem[] {
      if (!memorials.length) return [];
      return memorials
        .map((m) => ({ m, d: distM(lon, lat, m.lon, m.lat) }))
        .filter((x) => x.d < 3000)
        // headline sites count as 300 m closer than they are
        .sort((a, b) => (a.d - (a.m.major ? 300 : 0)) - (b.d - (b.m.major ? 300 : 0)))
        .slice(0, limit)
        .map(({ m, d }) => ({
          key: `wall:${m.id}`, title: m.nameEn ?? m.name, detail: KINDS[m.kind].label, lon: m.lon, lat: m.lat, dist: Math.round(d),
          color: hex(KINDS[m.kind].night), blurb: m.extract ?? m.inscription ?? undefined, select: () => memorialSelection(m),
        }));
    },
  };
  return ctrl;
}
