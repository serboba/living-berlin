// Roadworks, closures and hazards from the Verkehrsinformationszentrale Berlin (VIZ), dl-de/by-2.0, served by
// server/src/feeds/viz-roadworks.ts at /api/feeds/viz-roadworks (polled upstream every 5 min).
//
// Closed road sections become thin glowing barrier walls (height and colour by severity: full closure red, one
// direction closed orange-red, roadworks orange, hazards amber) with a striped top rail and a pulsing glow on the
// road. Point-only events and hazards get a warning beacon: a thin light pillar with a blinking lamp and a ground
// ring that pulses. Geometry is built once per data update; per frame only a few uniform props (opacity, radius
// scale) change.
import type { Layer, PickingInfo } from '@deck.gl/core';
import { ColumnLayer, PathLayer, PolygonLayer, ScatterplotLayer } from '@deck.gl/layers';
import { PathStyleExtension } from '@deck.gl/extensions';
import type maplibregl from 'maplibre-gl';
import { getJSON, type LayerController, type LayerMeta, type Selection } from '../../core/types.ts';
import { themeFor } from '../../map/style.ts';

type RoadKind = 'closure' | 'roadworks' | 'hazard' | 'disruption';
interface RoadEvent {
  id: string; kind: RoadKind; severity: 'full' | 'direction' | 'partial' | null;
  street: string; section: string | null; direction: string | null; text: string;
  from: string | null; to: string | null; lanes: [number, number] | null;
  point: [number, number] | null; lines: number[][]; updated: string | null; src: 'viz' | 'tic';
}
interface RoadData { events: RoadEvent[]; counts: Record<RoadKind | 'future' | 'expired', number> }
interface Api { updated: number | null; stale: boolean; error: string | null; data: RoadData | null }

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

const POLL_MS = 120_000; // our server's cache; upstream is polled every 5 min
const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320;
const KY = 110_574;

const C_FULL: RGB = [255, 48, 64];
const C_DIR: RGB = [236, 72, 153]; // pink: distinct from the warm road colours
const C_WORKS: RGB = [255, 112, 16]; // deep orange
const C_HAZARD: RGB = [168, 85, 247]; // violet: yellow vanished on the amber roads
const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

function style(e: RoadEvent): { rgb: RGB; h: number; label: string } {
  if (e.kind === 'closure') return e.severity === 'direction' ? { rgb: C_DIR, h: 5, label: 'Closed in one direction' } : { rgb: C_FULL, h: 7, label: e.severity === 'full' ? 'Full closure' : 'Closure' };
  if (e.kind === 'roadworks') return { rgb: C_WORKS, h: 3.5, label: e.severity === 'partial' ? 'Roadworks, lanes reduced' : 'Roadworks' };
  return { rgb: C_HAZARD, h: 2.5, label: e.kind === 'hazard' ? 'Hazard / obstruction' : 'Disruption' };
}

interface Seg { e: number; path: number[][]; top: number[][]; rgb: RGB; h: number }
interface Wall { e: number; poly: number[][]; rgb: RGB; h: number }
interface Beacon { e: number; p: [number, number]; rgb: RGB; hazard: boolean; ph: number }

/** A thin polygon around a polyline (half-width w metres): left side, then right side reversed. */
function ribbon(pts: number[][], w: number): number[][] | null {
  if (pts.length < 2) return null;
  const L: number[][] = [], R: number[][] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    dx /= len; dy /= len;
    const nx = -dy * w, ny = dx * w;
    L.push([pts[i][0] + nx / KX, pts[i][1] + ny / KY]);
    R.push([pts[i][0] - nx / KX, pts[i][1] - ny / KY]);
  }
  if (L.length < 2) return null;
  return [...L, ...R.reverse(), L[0]];
}

function build(events: RoadEvent[]) {
  const segs: Seg[] = [], walls: Wall[] = [], beacons: Beacon[] = [];
  events.forEach((ev, i) => {
    const { rgb, h } = style(ev);
    for (const flat of ev.lines) {
      const path: number[][] = [];
      for (let k = 0; k + 1 < flat.length; k += 2) path.push([flat[k], flat[k + 1]]);
      if (path.length < 2) continue;
      segs.push({ e: i, path, top: path.map((p) => [p[0], p[1], h + 0.15]), rgb, h });
      const poly = ribbon(path, 0.6);
      if (poly) walls.push({ e: i, poly, rgb, h });
    }
    // beacon at the event point for hazards and for anything that has no line to draw
    if (ev.point && (ev.kind === 'hazard' || ev.kind === 'disruption' || !ev.lines.length)) {
      beacons.push({ e: i, p: ev.point, rgb, hazard: ev.kind === 'hazard', ph: (i * 0.618) % 1 });
    }
  });
  return { segs, walls, beacons };
}

const fmtDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const when = (iso: string | null) => (iso ? fmtDate.format(new Date(iso)) : null);

export default function createRoadworksLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let api: Api | null = null;
  let events: RoadEvent[] = [];
  let geo = build([]);
  let byId = new Map<string, number>();
  let selected: string | null = null;
  let selIdx = -1;
  let dark = true;
  let darkAt = 0;

  async function poll() {
    try {
      const r = await getJSON<Api>('/api/feeds/viz-roadworks');
      const changed = r.data && r.updated !== api?.updated;
      api = { ...r, data: r.data ?? api?.data ?? null };
      if (changed && r.data) {
        events = r.data.events;
        geo = build(events);
        byId = new Map(events.map((e, i) => [e.id, i]));
        selIdx = selected ? byId.get(selected) ?? -1 : -1;
      }
    } catch (e) {
      api = { updated: api?.updated ?? null, stale: true, error: String(e), data: api?.data ?? null };
    }
  }

  const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;
  const ADDITIVE = { depthWriteEnabled: false, blend: true, blendColorSrcFactor: 'src-alpha', blendColorDstFactor: 'one', blendAlphaSrcFactor: 'one', blendAlphaDstFactor: 'one' } as const;
  const dash = new PathStyleExtension({ dash: true });
  const STRIPES: [number, number] = [2, 2];
  const MATERIAL = { ambient: 0.7, diffuse: 0.5, shininess: 12, specularColor: [255, 230, 200] as RGB };

  function layers(nowMs: number): Layer[] {
    if (!events.length) return [];
    if (nowMs - darkAt > 5000) { dark = themeFor(new Date(nowMs)).isDark; darkAt = nowMs; }
    const zoom = map?.getZoom() ?? 13;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 520);
    const ring = (nowMs % 1800) / 1800; // 0 → 1 expanding ring
    const blink = (nowMs % 1200) < 260;
    const near = Math.max(0, Math.min(1, (zoom - 12.3) / 1.2));
    const sel = selIdx;
    const out: Layer[] = [];

    // glow on the road surface under every affected section
    out.push(new PathLayer<Seg>({
      id: 'roadworks-glow', data: geo.segs,
      getPath: (d) => d.path as any, getColor: (d) => [...d.rgb, d.e === sel ? 150 : dark ? 70 : 60] as RGBA,
      getWidth: (d) => (d.e === sel ? 26 : 16), widthUnits: 'meters', widthMinPixels: 3, widthMaxPixels: 22,
      capRounded: true, jointRounded: true,
      opacity: 0.55 + 0.45 * pulse,
      pickable: true,
      parameters: (dark ? ADDITIVE : NO_DEPTH_WRITE) as any,
      updateTriggers: { getColor: [sel, dark], getWidth: sel },
    }));
    // the barrier: a thin extruded wall along the section…
    if (near > 0.01) {
      out.push(new PolygonLayer<Wall>({
        id: 'roadworks-walls', data: geo.walls,
        getPolygon: (d) => d.poly as any, extruded: true, wireframe: false,
        getElevation: (d) => d.h * (d.e === sel ? 1.4 : 1),
        getFillColor: (d) => (d.e === sel ? [255, 214, 200, 250] : [...d.rgb, 235]) as RGBA,
        material: MATERIAL,
        pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 110],
        opacity: near,
        updateTriggers: { getFillColor: sel, getElevation: sel },
      }));
      // …with a striped rail on top (red/white barrier tape)
      out.push(new PathLayer<Seg>({
        id: 'roadworks-rail', data: geo.segs,
        getPath: (d: Seg) => d.top as any, getColor: [255, 255, 255, 240],
        getWidth: 1.6, widthUnits: 'meters', widthMinPixels: 1.5, widthMaxPixels: 4,
        getDashArray: STRIPES, dashJustified: false, extensions: [dash],
        opacity: near,
        parameters: NO_DEPTH_WRITE,
      } as any));
    } else {
      // zoomed out: a crisp core line so closures still read as lines
      out.push(new PathLayer<Seg>({
        id: 'roadworks-core', data: geo.segs,
        getPath: (d) => d.path as any, getColor: (d) => [...d.rgb, 230] as RGBA,
        getWidth: 4, widthUnits: 'meters', widthMinPixels: 1.5, widthMaxPixels: 4,
        capRounded: true, pickable: true,
        parameters: NO_DEPTH_WRITE,
      }));
    }
    // beacons
    const bc = geo.beacons;
    if (bc.length) {
      out.push(new ScatterplotLayer<Beacon>({
        id: 'roadworks-ring', data: bc,
        getPosition: (d) => d.p, getRadius: (d) => (d.hazard ? 26 : 18), radiusUnits: 'meters', radiusMinPixels: 4,
        radiusScale: 0.3 + ring * 1.2,
        filled: false, stroked: true, getLineColor: (d) => [...d.rgb, 255] as RGBA, lineWidthMinPixels: 1.5,
        opacity: (1 - ring) * 0.9,
        parameters: NO_DEPTH_WRITE,
      }));
      out.push(new ScatterplotLayer<Beacon>({
        id: 'roadworks-beacon-base', data: bc,
        getPosition: (d) => d.p, getRadius: 7, radiusUnits: 'meters', radiusMinPixels: 3, radiusMaxPixels: 9,
        getFillColor: (d) => (d.e === sel ? [255, 255, 255, 255] : [...d.rgb, 230]) as RGBA,
        stroked: true, getLineColor: dark ? [30, 20, 10, 200] : [255, 255, 255, 230], lineWidthMinPixels: 1,
        pickable: true,
        updateTriggers: { getFillColor: sel, getLineColor: dark },
        parameters: NO_DEPTH_WRITE,
      }));
      if (near > 0.01) {
        out.push(new ColumnLayer<Beacon>({
          id: 'roadworks-pillar', data: bc,
          getPosition: (d) => d.p, radius: 0.9, diskResolution: 8, extruded: true,
          getElevation: (d) => (d.hazard ? 14 : 10),
          getFillColor: (d) => [...d.rgb, 220] as RGBA,
          material: MATERIAL, pickable: true, opacity: near,
        }));
        out.push(new ScatterplotLayer<Beacon>({
          id: 'roadworks-lamp', data: bc,
          getPosition: (d) => [d.p[0], d.p[1], d.hazard ? 14.5 : 10.5], getRadius: 5, radiusUnits: 'pixels',
          getFillColor: (d) => [...d.rgb, 255] as RGBA,
          radiusScale: blink ? 1.7 : 0.9,
          opacity: near * (blink ? 1 : 0.55),
          parameters: (dark ? ADDITIVE : NO_DEPTH_WRITE) as any,
        }));
      }
    }
    return out;
  }

  const ctrl: LayerController = {
    id: 'roadworks',
    label: 'Roadworks & incidents',
    visible: false,
    color: '#FF6034',
    group: 'Move',
    start(m) {
      map = m;
      void poll();
      setInterval(poll, POLL_MS);
    },
    setVisible(v) { ctrl.visible = v; },
    deckLayers(nowMs) { return ctrl.visible ? layers(nowMs) : []; },
    meta(): LayerMeta {
      const c = api?.data?.counts;
      const full = events.filter((e) => e.kind === 'closure' && e.severity === 'full').length;
      return {
        updated: api?.updated ?? null,
        stale: api?.stale ?? true,
        error: api?.error ?? null,
        summary: c ? `${c.closure} closures · ${c.roadworks} roadworks · ${c.hazard} hazards` : api?.error ? 'Roadworks unavailable' : 'Loading roadworks…',
        stats: c ? { Closures: c.closure, Roadworks: c.roadworks, Hazards: c.hazard } : undefined,
        legend: c ? [
          { color: hex(C_FULL), label: 'Full closure', count: full },
          { color: hex(C_DIR), label: 'Closed in one direction / closure', count: c.closure - full },
          { color: hex(C_WORKS), label: 'Roadworks', count: c.roadworks },
          { color: hex(C_HAZARD), label: 'Hazard / obstruction', count: c.hazard + c.disruption },
        ] : undefined,
      };
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id ?? '';
      if (!id.startsWith('roadworks-') || !info.object) return null;
      const i = (info.object as { e: number }).e;
      const ev = events[i];
      if (!ev) return null;
      const { rgb, label } = style(ev);
      const fields: [string, string][] = [['Type', label]];
      if (ev.section && ev.section !== ev.street) fields.push(['Section', ev.section]);
      if (ev.direction) fields.push(['Direction', ev.direction]);
      if (ev.lanes) fields.push(['Lanes closed', `${ev.lanes[0]} of ${ev.lanes[1]}`]);
      const from = when(ev.from), to = when(ev.to);
      fields.push(['Valid', from && to ? `${from} – ${to}` : from ? `since ${from}` : to ? `until ${to}` : 'not stated']);
      if (ev.text) fields.push(['Message', ev.text]);
      fields.push(['Source', `VIZ Berlin, ${ev.src === 'viz' ? 'Verkehrsredaktion' : 'Landesmeldestelle'} (dl-de/by-2.0)`]);
      const anchor: [number, number] | null = ev.point ?? (ev.lines[0] ? [ev.lines[0][0], ev.lines[0][1]] : null);
      return {
        kind: 'other',
        key: ev.id,
        title: ev.street,
        subtitle: [label, ev.direction].filter(Boolean).join(' · '),
        color: hex(rgb),
        fields,
        position: () => (byId.has(ev.id) ? anchor : null),
      };
    },
    setSelected(key) { selected = key; selIdx = key ? byId.get(key) ?? -1 : -1; },
  };
  return ctrl;
}
