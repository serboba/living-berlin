// Wall pieces: what SURVIVES of the Berlin Wall (stretches still standing, hinterland wall, segments put up elsewhere,
// watchtowers), from OpenStreetMap via /api/feeds/berlin-wall (`pieces`, server: feeds/_wall-pieces.ts). Off by
// default; part of the "Divided Berlin" view.
// Look ("real and still there", unlike the glowing historic course of wall.ts): solid concrete-grey lines with a dark
// outline, at close range solid grey walls at their real mapped height; points are a wall-segment or watchtower icon
// with a dark rim. Labels from z14.5. Card: what it is, how much survives, access, photo (Wikimedia Commons).
// "Wall walk" planner (preset under the layer, or "Plan a Wall walk" on a card): pieces sorted by distance from you
// (browser location, else the map centre), tick the ones to visit, ordered nearest-first; the route is drawn as a
// dashed line of STRAIGHT segments (real paths are longer), with distance, walking time and links to Google Maps or
// GraphHopper (OpenStreetMap) walking directions.
import { IconLayer, PathLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, NearbyItem, Selection } from '../../core/types.ts';
import type { WallData } from '../../../../server/src/feeds/berlin-wall.ts';
import type { PieceKind, WallPiece } from '../../../../server/src/feeds/_wall-pieces.ts';
import { FONT, ON_TOP, isDark, smooth, type Api, type RGBA } from './_city.ts';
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
const HALF_W = 0.6;
const KX = 111_320 * Math.cos(52.5 * Math.PI / 180), KY = 111_320;

// icons (SVG data URLs): an L-shaped "Grenzmauer 75" segment and a watchtower, concrete grey with a dark rim
const svg = (body: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">${body}</svg>`);
const ICONS = {
  piece: { url: svg('<rect x="2" y="2" width="44" height="44" rx="10" fill="#1a1c22"/><path d="M17 9h10q3 0 3 3v22h7v5H11v-5h6z" fill="#c7c9ce"/><path d="M17 12h10" stroke="#8d9097" stroke-width="2"/>'), width: 48, height: 48, id: 'piece' },
  tower: { url: svg('<rect x="2" y="2" width="44" height="44" rx="10" fill="#1a1c22"/><path d="M15 9h18v4l-2 0v4h-14v-4h-2z" fill="#c7c9ce"/><path d="M19 17h10l2 22H17z" fill="#c7c9ce"/><rect x="18" y="11" width="12" height="2" fill="#1a1c22"/>'), width: 48, height: 48, id: 'tower' },
};

interface Quad { poly: [number, number][]; h: number }
function quads(p: WallPiece): Quad[] {
  const out: Quad[] = [];
  const hgt = p.heightM ?? 3.6;
  for (const f of p.paths) {
    for (let i = 2; i + 1 < f.length; i += 2) {
      const x0 = f[i - 2], y0 = f[i - 1], x1 = f[i], y1 = f[i + 1];
      const dx = (x1 - x0) * KX, dy = (y1 - y0) * KY, len = Math.hypot(dx, dy);
      if (len < 0.3) continue;
      const nx = (-dy / len) * HALF_W / KX, ny = (dx / len) * HALF_W / KY;
      out.push({ poly: [[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]], h: hgt });
    }
  }
  return out;
}
const toPath = (f: number[]): [number, number][] => { const o: [number, number][] = []; for (let i = 0; i + 1 < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };

export default function createPiecesLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let pieces: WallPiece[] = [];
  let byId = new Map<string, WallPiece>();
  let paths: { p: WallPiece; path: [number, number][] }[] = [];
  let walls: Quad[] = [];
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
      walls = pieces.flatMap(quads);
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
          capRounded: true, jointRounded: true, parameters: ON_TOP as any, opacity: 1 - near * 0.6,
        }),
        new PathLayer<{ p: WallPiece; path: [number, number][] }>({
          id: 'pieces-lines', data: paths, getPath: (d) => d.path as any,
          getColor: (d) => (d.p.kind === 'segment' ? [141, 144, 151, 255] : d.p.kind === 'hinterland' ? [169, 172, 179, 255] : top) as RGBA,
          getWidth: 4.5, widthUnits: 'pixels', capRounded: true, jointRounded: true,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 200], parameters: ON_TOP as any, opacity: 1 - near * 0.6,
          updateTriggers: { getColor: dark },
        }),
      ];
      if (near > 0.01) {
        layers.push(new SolidPolygonLayer<Quad>({
          id: 'pieces-3d', data: walls, getPolygon: (d) => d.poly as any, extruded: true, getElevation: (d) => d.h,
          getFillColor: dark ? [170, 172, 176, 255] : [196, 198, 202, 255], material: { ambient: 0.6, diffuse: 0.6, shininess: 4, specularColor: [60, 60, 60] },
          opacity: near,
        }));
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
      layers.push(new IconLayer<WallPiece>({
        id: 'pieces-icons', data: pieces,
        getPosition: (p) => [p.lon, p.lat, p.kind === 'tower' ? 10 : 4],
        getIcon: (p) => (p.kind === 'tower' ? ICONS.tower : ICONS.piece) as any,
        getSize: (p) => (`piece:${p.id}` === selected ? 34 : chosen.has(p.id) ? 28 : p.lengthM >= 50 || p.kind === 'tower' ? 24 : 19), sizeUnits: 'pixels',
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 120],
        opacity: smooth((z - 10.5) / 0.6), parameters: ON_TOP as any,
        updateTriggers: { getSize: [selected, version] },
      }));
      if (z >= 14.5) {
        layers.push(new TextLayer<WallPiece>({
          id: 'pieces-labels', data: pieces, getPosition: (p) => [p.lon, p.lat, 6], getText: (p) => p.name,
          getSize: 11.5, sizeUnits: 'pixels', getPixelOffset: [0, -18], getColor: dark ? [225, 228, 234, 245] : [40, 44, 54, 255],
          fontFamily: FONT, fontWeight: 650, characterSet: 'auto', getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 230] : [255, 255, 255, 240], fontSettings: { sdf: true, buffer: 4 },
          opacity: smooth((z - 14.5) / 0.5), parameters: ON_TOP as any,
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if (id === 'pieces-icons' && info.object) return pieceSelection(info.object as WallPiece);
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
