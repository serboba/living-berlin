// Wall pieces: what SURVIVES of the Berlin Wall (stretches still standing, hinterland wall, segments put up elsewhere,
// watchtowers), from OpenStreetMap via /api/feeds/berlin-wall (`pieces`, server: feeds/_wall-pieces.ts). Off by
// default; part of the "Divided Berlin" view.
// Look ("real and still there", unlike the glowing historic course of wall.ts): 3D models of the Wall's L-shaped
// concrete elements (_wall-slab.ts), like the Christmas trees of city-markets.ts. Below z15 every piece is a row of three
// elements (a watchtower model for towers) scaled up so it stays ~30–50 px tall and can be found from the city view;
// from z15 the elements stand along the piece's real OSM line, 1.2 m apart, height exaggerated (×8 at z15 → real 3.6 m
// by z18.5). Pieces OSM marks as murals (East Side Gallery…) are graffiti-painted. A faint cool uplight at night.
// Solid concrete-grey lines with a dark outline mark the footprint. Labels from z14.5. Card: what it is, how much survives, access, photo (Wikimedia Commons).
// "Wall walk" planner (preset under the layer, or "Plan a Wall walk" on a card): pieces sorted by distance from you
// (browser location, else the map centre), tick the ones to visit, ordered nearest-first; the route is drawn as a
// dashed line of STRAIGHT segments (real paths are longer), with distance, walking time and links to Google Maps or
// GraphHopper (OpenStreetMap) walking directions.
import { PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import { SimpleMeshLayer } from '@deck.gl/mesh-layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, NearbyItem, Selection } from '../../core/types.ts';
import type { WallData } from '../../../../server/src/feeds/berlin-wall.ts';
import type { PieceKind, WallPiece } from '../../../../server/src/feeds/_wall-pieces.ts';
import { ADDITIVE, FONT, ON_TOP, isDark, smooth, type Api, type RGBA } from './_city.ts';
import { MURAL_VARIANTS, ROW, ROW_MURAL, SLAB, SLAB_H, SLAB_MURAL, SLAB_W, TOWER, TOWER_H } from './_wall-slab.ts';
import { wallData, wallShared } from './_wall-data.ts';
import { dist, googleMapsUrl, graphHopperUrl, orderStops, walkLength } from './_wall-walk.ts';
import { chooseOrigin, fmtDist, type GeoError, type Origin } from '../../ui/nearby-pick.ts';
import { h, setText } from '../../ui/dom.ts';
import './wall-pieces.css';

export const PIECE_KIND: Record<PieceKind, { label: string; what: string }> = {
  original: { label: 'Original Wall, in place', what: 'A stretch of the border wall still standing where it stood in 1989' },
  hinterland: { label: 'Hinterland wall, in place', what: 'A stretch of the inner wall on the East Berlin side of the death strip, still where it stood' },
  segment: { label: 'Wall segment(s)', what: 'Pieces of the Wall standing away from the mapped 1989 line: mostly segments moved here after 1990, or walls the official course data does not show' },
  tower: { label: 'Watchtower', what: 'A surviving border watchtower' },
};
const CONCRETE: RGBA = [178, 180, 184, 255], CONCRETE_DAY: RGBA = [150, 152, 158, 255], RIM: RGBA = [24, 26, 32, 255];
const KX = 111_320 * Math.cos(52.5 * Math.PI / 180), KY = 111_320;
const DETAIL_Z = 15; // from here line pieces stand element by element along their real line
const mppAt = (z: number) => 47_650 / 2 ** z; // metres per CSS pixel at Berlin's latitude
/** Marker scale below DETAIL_Z: a row of elements stays ~30 px (z10) to ~52 px (z14.5) tall; quantised. */
export function markerScale(z: number): number {
  const px = 30 + 22 * Math.min(1, Math.max(0, (z - 10) / 4.5));
  return Math.round(Math.max(1, (px * mppAt(z)) / SLAB_H) * 4) / 4;
}
/** Height exaggeration of the elements along the line from DETAIL_Z: ~40 px tall up to z16.5 (×8 at z15, ×4 at z16),
 *  easing to the real 3.6 m by z18.5. */
export function slabScale(z: number): number {
  const raw = Math.max(1, (40 * mppAt(z)) / SLAB_H);
  const fade = Math.min(1, Math.max(0, (18.5 - z) / 2));
  return Math.round((1 + (raw - 1) * fade) * 4) / 4;
}
/** One element along a piece's line. */
interface Slab { p: WallPiece; pos: [number, number]; yaw: number; v: number }
/** Elements every SLAB_W metres along each path, turned along the line; v = mural variant. */
export function slabsAlong(p: WallPiece): Slab[] {
  const out: Slab[] = [];
  let k = 0;
  for (const f of p.paths) {
    let carry = SLAB_W / 2; // distance to the next element centre
    for (let i = 2; i + 1 < f.length; i += 2) {
      const x0 = f[i - 2], y0 = f[i - 1], x1 = f[i], y1 = f[i + 1];
      const dx = (x1 - x0) * KX, dy = (y1 - y0) * KY, len = Math.hypot(dx, dy);
      if (len < 0.05) continue;
      const yaw = (Math.atan2(dy, dx) * 180) / Math.PI;
      let s = carry;
      for (; s <= len; s += SLAB_W) out.push({ p, pos: [x0 + ((x1 - x0) * s) / len, y0 + ((y1 - y0) * s) / len], yaw, v: k++ % MURAL_VARIANTS });
      carry = s - len;
    }
  }
  return out;
}
/** Direction of the piece's line at its anchor (degrees, as slabsAlong), 0 for points. */
function anchorYaw(p: WallPiece): number {
  let best = Infinity, yaw = 0;
  for (const f of p.paths) for (let i = 2; i + 1 < f.length; i += 2) {
    const mx = (f[i - 2] + f[i]) / 2, my = (f[i - 1] + f[i + 1]) / 2;
    const d = Math.hypot((mx - p.lon) * KX, (my - p.lat) * KY);
    if (d < best) { best = d; yaw = (Math.atan2((f[i + 1] - f[i - 1]) * KY, (f[i] - f[i - 2]) * KX) * 180) / Math.PI; }
  }
  return yaw;
}
const toPath = (f: number[]): [number, number][] => { const o: [number, number][] = []; for (let i = 0; i + 1 < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };

export default function createPiecesLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let pieces: WallPiece[] = [];
  let byId = new Map<string, WallPiece>();
  let paths: { p: WallPiece; path: [number, number][] }[] = [];
  let slabs: Slab[] = [];
  let slabsBy: Slab[][] = []; // [plain, mural variant 0..3]
  let yawOf = new Map<string, number>();
  let builtAt = 0;
  let selected: string | null = null;
  let loading = false;
  let version = 0;
  let meta: LayerMeta = { updated: null, stale: false, summary: 'What survives of the Wall · switch on to load' };
  const dash = new PathStyleExtension({ dash: true });

  // walk planner state
  const chosen = new Set<string>();
  let origin: Origin | null = null;
  let route: WallPiece[] = [];

  function onData(r: Api<WallData>) {
    const d = r.data?.pieces ?? null;
    if (d && r.data!.builtAt !== builtAt) {
      builtAt = r.data!.builtAt;
      pieces = d.list;
      byId = new Map(pieces.map((p) => [p.id, p]));
      paths = pieces.flatMap((p) => p.paths.map((f) => ({ p, path: toPath(f) })));
      slabs = pieces.filter((p) => p.kind !== 'tower').flatMap(slabsAlong);
      slabsBy = [slabs.filter((x) => !x.p.mural), ...Array.from({ length: MURAL_VARIANTS }, (_, v) => slabs.filter((x) => x.p.mural && x.v === v))];
      yawOf = new Map(pieces.map((p) => [p.id, anchorYaw(p)]));
      for (const id of [...chosen]) if (!byId.has(id)) chosen.delete(id);
      version++;
      rebuildRoute();
    }
    const total = pieces.reduce((s, p) => s + (p.kind === 'original' || p.kind === 'hinterland' ? p.lengthM : 0), 0);
    const n = (k: PieceKind) => pieces.filter((p) => p.kind === k).length;
    meta = pieces.length
      ? {
          updated: r.updated, stale: r.stale, error: r.error,
          summary: `${pieces.length} surviving pieces · ${(total / 1000).toFixed(1)} km still in place`,
          stats: { Pieces: pieces.length, 'In place (m)': total },
          legend: [
            { color: '#c7c9ce', label: 'Original wall, in place', count: n('original') },
            { color: '#a9acb3', label: 'Hinterland wall, in place', count: n('hinterland') },
            { color: '#8d9097', label: 'Segments elsewhere', count: n('segment') },
            { color: '#c7c9ce', label: 'Watchtowers', count: n('tower') },
          ],
        }
      : { updated: r.updated, stale: true, error: r.error, summary: r.error ? 'Wall pieces unavailable' : r.data ? 'No pieces in this build yet' : 'Loading the Wall pieces…' };
  }
  function load() {
    if (loading) return;
    loading = true;
    meta = { ...meta, summary: 'Loading the Wall pieces…' };
    wallData(onData);
  }

  function pieceSelection(p: WallPiece): Selection {
    const fields: [string, string][] = [['What', PIECE_KIND[p.kind].what]];
    if (p.lengthM >= 2) fields.push(['How much survives', `${p.lengthM.toLocaleString('en')} m of wall here, as mapped in OpenStreetMap`]);
    if (p.heightM) fields.push(['Height', `${p.heightM} m`]);
    if (p.description) fields.push(['Description', p.description]);
    fields.push(['Where', [p.area, p.near && p.near !== p.name ? `near ${p.near}` : null].filter(Boolean).join(', ') || '–']);
    fields.push(['1989 line', p.dist <= 15 ? 'On the line of the Wall as it stood in April 1989' : `${p.dist.toLocaleString('en')} m from the mapped 1989 course`]);
    fields.push(['Access', p.kind === 'tower' ? 'Outdoors, free to see from outside; inside only on occasional openings or tours, if at all' : 'Outdoors and free to see']);
    if (origin) fields.push(['From you', fmtDist(dist(origin, p))]);
    fields.push(['OpenStreetMap', `https://www.openstreetmap.org/${({ n: 'node', w: 'way', r: 'relation' } as Record<string, string>)[p.id[0]] ?? 'node'}/${p.id.slice(1)}`]);
    fields.push(['Source', `© OpenStreetMap contributors (ODbL)${p.photo ? '; photo: Wikimedia Commons (credit on the photo)' : ''}`]);
    return {
      kind: 'other', key: `piece:${p.id}`, title: p.name, subtitle: `Berlin Wall · ${PIECE_KIND[p.kind].label}`, color: '#c7c9ce', fields,
      basis: 'observed',
      photo: p.photo ? { ...p.photo, alt: `Photo: ${p.name}` } : null,
      position: () => (byId.has(p.id) ? [p.lon, p.lat] : null),
      actions: [
        { label: 'Add to walk', get pressed() { return chosen.has(p.id); }, run: () => { toggleChosen(p.id); } },
        { label: 'Plan a Wall walk', run: () => openPanel() },
      ],
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // walk planner panel

  let panel: HTMLElement | null = null;
  let listEl: HTMLElement | null = null;
  let noteEl: HTMLElement | null = null;
  let sumEl: HTMLElement | null = null;
  let linksEl: HTMLElement | null = null;
  const panelOpen = () => !!panel && !panel.hidden;

  function locate(): Promise<{ pos: { lon: number; lat: number; accuracy?: number } | null; err: GeoError | null }> {
    if (!('geolocation' in navigator)) return Promise.resolve({ pos: null, err: 'unsupported' });
    return new Promise((resolve) => navigator.geolocation.getCurrentPosition(
      (p) => resolve({ pos: { lon: p.coords.longitude, lat: p.coords.latitude, accuracy: p.coords.accuracy }, err: null }),
      (e) => resolve({ pos: null, err: e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable' }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    ));
  }
  function toggleChosen(id: string) {
    if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
    rebuildRoute();
    renderList();
  }
  function rebuildRoute() {
    route = origin ? orderStops(origin, pieces.filter((p) => chosen.has(p.id))) : [];
    version++;
    renderSummary();
  }
  function renderSummary() {
    if (!sumEl || !linksEl) return;
    if (!origin || !route.length) {
      setText(sumEl, 'Tick pieces to build a walk.');
      linksEl.replaceChildren();
      return;
    }
    const { m, min } = walkLength(origin, route);
    setText(sumEl, `${route.length} stop${route.length > 1 ? 's' : ''} · ${(m / 1000).toFixed(1)} km · about ${min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`} on foot (straight lines; real paths are longer)`);
    linksEl.replaceChildren(
      h('a', { class: 'lb-btn', href: googleMapsUrl(origin, route), target: '_blank', rel: 'noopener noreferrer', text: route.length > 10 ? 'Google Maps (first 10)' : 'Google Maps' }),
      h('a', { class: 'lb-btn', href: graphHopperUrl(origin, route), target: '_blank', rel: 'noopener noreferrer', text: 'GraphHopper (OSM)' }),
    );
  }
  function renderList() {
    if (!listEl || !origin) return;
    const o = origin;
    const rows = pieces.map((p) => ({ p, d: dist(o, p) })).sort((a, b) => a.d - b.d);
    const order = new Map(route.map((p, i) => [p.id, i + 1]));
    listEl.replaceChildren(...rows.map(({ p, d }) => {
      const box = h('input', { type: 'checkbox', checked: chosen.has(p.id), 'aria-label': `Add ${p.name} to the walk` }) as HTMLInputElement;
      box.checked = chosen.has(p.id);
      box.addEventListener('change', () => toggleChosen(p.id));
      const n = order.get(p.id);
      const name = h('button', { class: 'lb-ww-name', type: 'button', text: p.name, title: 'Show on the map' });
      name.addEventListener('click', () => { map?.flyTo({ center: [p.lon, p.lat], zoom: Math.max(map.getZoom(), 16), duration: 1200, essential: true }); });
      return h('li', { class: chosen.has(p.id) ? 'is-on' : '' },
        box,
        h('span', { class: 'lb-ww-n', text: n ? String(n) : '' }),
        h('span', { class: 'lb-ww-text' }, name, h('span', { class: 'lb-ww-meta', text: `${PIECE_KIND[p.kind].label}${p.lengthM >= 10 ? ` · ${p.lengthM} m` : ''}` })),
        h('span', { class: 'lb-ww-dist', text: fmtDist(d) }));
    }));
  }
  async function openPanel() {
    if (!ctrl.visible) ctrl.setVisible(true);
    if (!panel) {
      listEl = h('ol', { class: 'lb-ww-list' });
      noteEl = h('p', { class: 'lb-ww-note' });
      sumEl = h('p', { class: 'lb-ww-sum' });
      linksEl = h('div', { class: 'lb-ww-links' });
      const close = h('button', { class: 'lb-iconbtn', type: 'button', 'aria-label': 'Close the Wall walk planner', text: '✕' });
      close.addEventListener('click', () => { panel!.hidden = true; });
      const nearest = h('button', { class: 'lb-btn', type: 'button', text: 'Nearest 5' });
      nearest.addEventListener('click', () => {
        if (!origin) return;
        const o = origin;
        chosen.clear();
        pieces.map((p) => ({ p, d: dist(o, p) })).sort((a, b) => a.d - b.d).slice(0, 5).forEach(({ p }) => chosen.add(p.id));
        rebuildRoute(); renderList();
      });
      const clear = h('button', { class: 'lb-btn', type: 'button', text: 'Clear' });
      clear.addEventListener('click', () => { chosen.clear(); rebuildRoute(); renderList(); });
      panel = h('section', { class: 'lb-wallwalk lb-glass', role: 'dialog', 'aria-label': 'Wall walk planner' },
        h('header', { class: 'lb-ww-head' }, h('div', {}, h('h2', { text: 'Wall walk' }), h('p', { class: 'lb-ww-sub', text: 'Surviving pieces of the Berlin Wall near you' })), close),
        noteEl,
        h('div', { class: 'lb-ww-tools' }, nearest, clear),
        listEl, sumEl, linksEl);
      document.body.append(panel);
    }
    panel.hidden = false;
    setText(noteEl!, 'Finding your location…');
    const c = map!.getCenter();
    const { pos, err } = await locate();
    origin = chooseOrigin(pos, err, { lon: c.lng, lat: c.lat });
    setText(noteEl!, origin.note ?? (origin.mode === 'you' ? 'Sorted by distance from you.' : 'Sorted by distance from the map centre.'));
    rebuildRoute();
    renderList();
  }

  const ctrl: LayerController = {
    id: 'wallpieces',
    label: 'Wall pieces (surviving)',
    color: '#c7c9ce',
    group: 'City',
    visible: false,
    presets: [{ id: 'wallwalk', label: 'Plan a Wall walk', hint: 'Pieces sorted by distance; tick some for a walking route', active: panelOpen, toggle: () => { if (panelOpen()) panel!.hidden = true; else void openPanel(); } }],
    start(m) { map = m; if (ctrl.visible) load(); },
    setVisible(v) {
      ctrl.visible = v;
      wallShared.piecesVisible = v;
      if (v) load();
      else if (panel) panel.hidden = true;
    },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!pieces.length || !ctrl.visible || !map) return [];
      const z = map.getZoom();
      const dark = isDark(nowMs);
      const top = dark ? CONCRETE : CONCRETE_DAY;
      const near = smooth((z - 15) / 0.8);
      const layers: Layer[] = [
        // dark rim, then the concrete line on top: solid, not glowing
        new PathLayer<{ p: WallPiece; path: [number, number][] }>({
          id: 'pieces-rim', data: paths, getPath: (d) => d.path as any, getColor: RIM, getWidth: 8, widthUnits: 'pixels',
          capRounded: true, jointRounded: true, parameters: ON_TOP as any, opacity: 1 - near,
        }),
        new PathLayer<{ p: WallPiece; path: [number, number][] }>({
          id: 'pieces-lines', data: paths, getPath: (d) => d.path as any,
          getColor: (d) => (d.p.kind === 'segment' ? [141, 144, 151, 255] : d.p.kind === 'hinterland' ? [169, 172, 179, 255] : top) as RGBA,
          getWidth: 4.5, widthUnits: 'pixels', capRounded: true, jointRounded: true,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 200], parameters: ON_TOP as any, opacity: 1 - near,
          updateTriggers: { getColor: dark },
        }),
      ];
      // ---------- the 3D Wall elements ----------
      const detail = z >= DETAIL_Z;
      const ms = markerScale(z), ss = slabScale(z);
      const tint = (p: WallPiece): RGBA => (`piece:${p.id}` === selected ? [255, 232, 180, 255] : chosen.has(p.id) ? [255, 248, 236, 255] : dark ? [228, 230, 236, 255] : [255, 255, 255, 255]);
      const markers = detail ? pieces.filter((p) => !p.paths.length || p.kind === 'tower') : pieces;
      if (dark) {
        // a faint cool uplight on the ground (additive) so the concrete reads at night
        layers.push(new ScatterplotLayer<WallPiece>({
          id: 'pieces-uplight', data: markers, getPosition: (p) => [p.lon, p.lat],
          getRadius: (p) => (p.kind === 'tower' ? 2 : 2.6), radiusUnits: 'meters', radiusScale: detail ? ss : ms, radiusMinPixels: 6,
          getFillColor: [170, 200, 255, 42], parameters: ADDITIVE as any, updateTriggers: { getRadius: version },
        }));
        if (detail) {
          layers.push(new PathLayer<{ p: WallPiece; path: [number, number][] }>({
            id: 'pieces-uplight-line', data: paths, getPath: (d) => d.path as any, getColor: [170, 200, 255, 60],
            getWidth: 2.4 * ss, widthUnits: 'meters', widthMinPixels: 6, capRounded: true, jointRounded: true, parameters: ADDITIVE as any,
          }));
        }
      }
      const rowOf = (p: WallPiece) => p.kind === 'tower' ? 'tower' : p.mural ? 'mural' : 'plain';
      for (const kind of ['plain', 'mural', 'tower'] as const) {
        const data = markers.filter((p) => rowOf(p) === kind);
        if (!data.length) continue;
        layers.push(new SimpleMeshLayer<WallPiece>({
          id: `pieces-row-${kind}`, data, mesh: (kind === 'tower' ? TOWER : kind === 'mural' ? ROW_MURAL : ROW) as any,
          getPosition: (p) => [p.lon, p.lat, 0], getOrientation: (p) => [0, yawOf.get(p.id) ?? 0, 0],
          getColor: tint, sizeScale: detail ? (kind === 'tower' ? Math.max(1, ss * 0.6) : ss) : kind === 'tower' ? ms * 0.55 : ms, material: false,
          pickable: true, autoHighlight: true, highlightColor: [255, 240, 200, 90],
          updateTriggers: { getColor: [selected, version, dark, chosen.size], getOrientation: version },
        }));
      }
      if (detail) {
        slabsBy.forEach((data, i) => {
          if (!data.length) return;
          layers.push(new SimpleMeshLayer<Slab>({
            id: `pieces-slabs-${i}`, data, mesh: (i === 0 ? SLAB : SLAB_MURAL[i - 1]) as any,
            getPosition: (d) => [d.pos[0], d.pos[1], 0], getOrientation: (d) => [0, d.yaw, 0],
            getScale: [1, Math.min(ss, 3), ss], getColor: (d) => tint(d.p), material: false,
            pickable: true, autoHighlight: true, highlightColor: [255, 240, 200, 70],
            updateTriggers: { getColor: [selected, version, dark, chosen.size] },
          }));
        });
      }
      if (route.length && origin) {
        const o = origin;
        layers.push(new PathLayer<[number, number][]>({
          id: 'pieces-walk', data: [[[o.lon, o.lat], ...route.map((p) => [p.lon, p.lat] as [number, number])]], getPath: (d: [number, number][]) => d as any,
          getColor: dark ? [255, 255, 255, 230] : [30, 34, 46, 230], getWidth: 3, widthUnits: 'pixels',
          getDashArray: [3, 2], dashJustified: false, extensions: [dash], parameters: ON_TOP as any,
          updateTriggers: { getPath: version, getColor: dark },
        } as any));
        layers.push(new TextLayer<{ p: WallPiece; i: number }>({
          id: 'pieces-walk-n', data: route.map((p, i) => ({ p, i })), getPosition: (d: { p: WallPiece; i: number }) => [d.p.lon, d.p.lat, 8], getText: (d: { p: WallPiece; i: number }) => String(d.i + 1),
          getSize: 13, sizeUnits: 'pixels', getPixelOffset: [16, -16], getColor: [255, 255, 255, 255], fontFamily: FONT, fontWeight: 800,
          background: true, getBackgroundColor: [24, 26, 32, 235], backgroundPadding: [5, 2], parameters: ON_TOP as any,
          updateTriggers: { getPosition: version, getText: version },
        } as any));
      }
      if (z >= 14.5) {
        layers.push(new TextLayer<WallPiece>({
          id: 'pieces-labels', data: pieces, getPosition: (p) => [p.lon, p.lat, (p.kind === 'tower' ? TOWER_H * (detail ? Math.max(1, ss * 0.6) : ms * 0.55) : SLAB_H * (detail ? ss : ms)) + 2], getText: (p) => p.name,
          getSize: 11.5, sizeUnits: 'pixels', getPixelOffset: [0, -6], getColor: dark ? [225, 228, 234, 245] : [40, 44, 54, 255],
          fontFamily: FONT, fontWeight: 650, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 230] : [255, 255, 255, 240], fontSettings: { sdf: true, buffer: 4 },
          opacity: smooth((z - 14.5) / 0.5), parameters: ON_TOP as any,
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if (id?.startsWith('pieces-row-') && info.object) return pieceSelection(info.object as WallPiece);
      if (id?.startsWith('pieces-slabs-') && info.object) return pieceSelection((info.object as Slab).p);
      if (id === 'pieces-lines' && info.object) return pieceSelection((info.object as { p: WallPiece }).p);
      return null;
    },
    setSelected(k) { selected = k?.startsWith('piece:') ? k : null; },
    nearby(lon, lat, limit): NearbyItem[] {
      return pieces
        .map((p) => ({ p, d: dist({ lon, lat }, p) }))
        .filter((x) => x.d < 5000).sort((a, b) => a.d - b.d).slice(0, limit)
        .map(({ p, d }) => ({
          key: `piece:${p.id}`, title: p.name, detail: `${PIECE_KIND[p.kind].label}${p.lengthM >= 10 ? ` · ${p.lengthM} m` : ''}`,
          lon: p.lon, lat: p.lat, dist: Math.round(d), color: '#c7c9ce', blurb: PIECE_KIND[p.kind].what, select: () => pieceSelection(p),
        }));
    },
  };
  return ctrl;
}
