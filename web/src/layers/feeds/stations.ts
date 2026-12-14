// Stations: U-Bahn and S-Bahn stations as BVG-style markers (blue square "U", green circle "S", both for S+U, a small
// rail sign for regional-only stations) from zoom 12, their names from zoom 14 (decluttered on the CPU), and tram/bus
// stops as small dots from zoom 15.5 (names on hover). A tap opens the station's live departures in the search panel.
// Data: the transit worker's grouped stations (shared/transit-search.ts), no extra download.
import { IconLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import { focusView, type FocusId } from '../../core/focus.ts';
import { transitApi } from '../../transit/client.ts';
import { MODE_BIT, type StationsResult } from '../../../../shared/transit-search.ts';
import type { Mode } from '../../../../shared/transit.ts';
import { registerLabelObstacles, requestLabels, type LabelObstacle } from './_city.ts';

type Kind = 'su' | 'u' | 's' | 'r';
interface Stn { id: number; name: string; lon: number; lat: number; modes: number; kind: Kind | null; prio: number }

const ICON_Z = 12; // markers fade in from here
const LABEL_Z = 14;
const DOT_Z = 15.5; // tram / bus stops
const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;
const FONT = "'Mona Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const U_BLUE = '#115D91';
const S_GREEN = '#008D4F';
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Marker atlas, drawn once: 64 px tall icons. */
function atlas() {
  const H = 64;
  const c = document.createElement('canvas');
  c.width = 64 * 4 + 136; c.height = H;
  const g = c.getContext('2d')!;
  const letter = (t: string, x: number, size = 44) => {
    g.fillStyle = '#fff';
    g.font = `800 ${size}px ${FONT}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t, x, H / 2 + 2);
  };
  const U = (x: number) => {
    g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x + 2, 2, 60, 60, 12); g.fill();
    g.fillStyle = U_BLUE; g.beginPath(); g.roundRect(x + 6, 6, 52, 52, 9); g.fill();
    letter('U', x + 32);
  };
  const S = (x: number) => {
    g.fillStyle = '#fff'; g.beginPath(); g.arc(x + 32, 32, 30, 0, Math.PI * 2); g.fill();
    g.fillStyle = S_GREEN; g.beginPath(); g.arc(x + 32, 32, 26, 0, Math.PI * 2); g.fill();
    letter('S', x + 32);
  };
  const R = (x: number) => {
    g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x + 4, 4, 56, 56, 10); g.fill();
    g.fillStyle = '#C8102E'; g.beginPath(); g.roundRect(x + 8, 8, 48, 48, 7); g.fill();
    letter('R', x + 32, 36);
  };
  U(0); S(64); R(128);
  S(192); U(192 + 60); // S+U side by side (136 px wide, overlapping a little)
  const mapping = {
    u: { x: 0, y: 0, width: 64, height: H, anchorY: H / 2 },
    s: { x: 64, y: 0, width: 64, height: H, anchorY: H / 2 },
    r: { x: 128, y: 0, width: 64, height: H, anchorY: H / 2 },
    su: { x: 192, y: 0, width: 124, height: H, anchorY: H / 2 },
  };
  return { url: c.toDataURL(), mapping };
}

export default function createStationsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let all: Stn[] = [];
  let rail: Stn[] = [];
  let stops: Stn[] = [];
  let shownRail: Stn[] = [];
  let shownStops: Stn[] = [];
  let focusModes: Set<Mode> | null = null;
  let hovered: Stn | null = null;
  let updated: number | null = null;
  let error: string | null = null;
  let icons: ReturnType<typeof atlas> | null = null;
  let retry = 0;

  async function load() {
    try {
      const r: StationsResult | null = await transitApi.stations();
      if (!r) { retry = window.setTimeout(load, 3000); return; } // timetable still loading
      all = r.id.map((id, i) => {
        const m = r.modes[i];
        const u = !!(m & MODE_BIT.ubahn), s = !!(m & MODE_BIT.sbahn), re = !!(m & MODE_BIT.rail);
        const kind: Kind | null = u && s ? 'su' : u ? 'u' : s ? 's' : re ? 'r' : null;
        return { id, name: r.name[i], lon: r.lon[i], lat: r.lat[i], modes: m, kind, prio: kind === 'su' ? 4 : kind === 's' ? 3 : kind === 'u' ? 2 : kind === 'r' ? 1 : 0 };
      });
      rail = all.filter((s) => s.kind).sort((a, b) => b.prio - a.prio || a.name.length - b.name.length);
      stops = all.filter((s) => !s.kind && s.modes & (MODE_BIT.tram | MODE_BIT.bus | MODE_BIT.ferry));
      applyFocus();
      updated = Date.now();
      error = null;
    } catch (e) {
      error = String(e);
      retry = window.setTimeout(load, 10_000);
    }
  }

  function applyFocus() {
    const fm = focusModes;
    const has = (s: Stn, m: Mode) => !!(s.modes & MODE_BIT[m]);
    if (!fm) { shownRail = rail; shownStops = stops; }
    else {
      // in a focus view, only stations of that mode; tram/bus views show their stops as dots
      shownRail = rail.filter((s) => (fm.has('ubahn') && has(s, 'ubahn')) || (fm.has('sbahn') && (has(s, 'sbahn') || has(s, 'rail'))));
      shownStops = all.filter((s) => (fm.has('tram') && has(s, 'tram')) || (fm.has('bus') && has(s, 'bus')));
    }
    labelsKey = '';
  }

  // ---------- name labels: greedy screen-space declutter, redone when the camera moves ----------
  let labelsKey = '';
  let labels: Stn[] = [];
  function placeLabels(zoom: number, iconPx: number): Stn[] {
    if (!map || zoom < LABEL_Z - 0.3) return [];
    const c = map.getCenter();
    const key = [c.lng.toFixed(5), c.lat.toFixed(5), zoom.toFixed(2), map.getBearing().toFixed(1), map.getPitch().toFixed(1), shownRail.length].join('|');
    if (key === labelsKey) return labels;
    labelsKey = key;
    const W = map.getCanvas().clientWidth, H = map.getCanvas().clientHeight;
    const boxes: [number, number, number, number][] = [];
    const out: Stn[] = [];
    // icons first, so names never cover a marker
    const pts = shownRail.map((s) => ({ s, q: map!.project([s.lon, s.lat]) }));
    for (const { s, q } of pts) {
      const w = (s.kind === 'su' ? 1.95 : 1) * iconPx / 2;
      boxes.push([q.x - w, q.y - iconPx / 2, q.x + w, q.y + iconPx / 2]);
    }
    for (const { s, q } of pts) {
      if (q.x < -40 || q.y < 0 || q.x > W + 40 || q.y > H) continue;
      const w0 = (s.kind === 'su' ? 1.95 : 1) * iconPx / 2 + 5;
      const box: [number, number, number, number] = [q.x + w0, q.y - 9, q.x + w0 + s.name.length * 6.9 + 10, q.y + 9];
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      boxes.push(box);
      out.push(s);
    }
    labels = out;
    labelPx = iconPx;
    requestLabels(); // the City labels avoid (and defer to) these pills: redo their pass once the camera settles
    return out;
  }
  let labelPx = 14;
  /** The name pills on screen now, as obstacles for the City labels (layers/feeds/_city.ts). */
  function pillObstacles(): LabelObstacle[] {
    if (!map || !controller.visible || map.getZoom() < LABEL_Z - 0.3) return [];
    return labels.map((s) => {
      const q = map!.project([s.lon, s.lat]);
      const w = (s.kind === 'su' ? 1.95 : 1) * labelPx / 2;
      return { box: [q.x - w, q.y - 11, q.x + w + 5 + s.name.length * 6.9 + 10, q.y + 11], name: s.name, lon: s.lon, lat: s.lat };
    });
  }

  const controller: LayerController = {
    id: 'stations',
    label: 'Stations',
    visible: true,
    color: U_BLUE,
    group: 'Move',

    start(m) {
      map = m;
      icons = atlas();
      void load();
      registerLabelObstacles('stations', pillObstacles);
    },
    setVisible(v) { controller.visible = v; requestLabels(); },
    setFocus(f: FocusId) {
      const modes = focusView(f).modes;
      focusModes = modes ? new Set(modes) : null;
      applyFocus();
    },

    deckLayers(): Layer[] {
      if (!map || !icons || !all.length) return [];
      const zoom = map.getZoom();
      const out: Layer[] = [];
      const focused = !!focusModes;
      // focus views bring the stops of their mode in earlier
      const dotZ = focused ? (focusModes!.has('bus') ? 14 : 13.2) : DOT_Z;
      if (zoom >= dotZ - 0.4 && shownStops.length) {
        const a = clamp01((zoom - (dotZ - 0.4)) / 0.4);
        out.push(new ScatterplotLayer<Stn>({
          id: 'stations-stops', data: shownStops, pickable: true,
          getPosition: (d) => [d.lon, d.lat], radiusUnits: 'pixels', getRadius: zoom >= 17 ? 4.5 : 3.5,
          getFillColor: [250, 250, 255, Math.round(210 * a)],
          getLineColor: (d) => (d.modes & MODE_BIT.tram ? [214, 40, 40, Math.round(230 * a)] : [165, 40, 125, Math.round(230 * a)]),
          stroked: true, getLineWidth: 1.6, lineWidthUnits: 'pixels',
          onHover: (info) => { hovered = info.index >= 0 ? (info.object as Stn) : null; },
          updateTriggers: { getFillColor: a, getLineColor: a, getRadius: zoom >= 17 },
          parameters: ON_TOP,
        }));
      }
      if (zoom >= ICON_Z - 0.4 && shownRail.length) {
        const a = clamp01((zoom - (ICON_Z - 0.4)) / 0.4);
        // 14 px at z12 → 22 px at z16+
        const px = 14 + 8 * clamp01((zoom - 12) / 4);
        out.push(new IconLayer<Stn>({
          id: 'stations-icons', data: shownRail, pickable: true,
          iconAtlas: icons.url, iconMapping: icons.mapping,
          getIcon: (d) => d.kind!, getPosition: (d) => [d.lon, d.lat],
          getSize: px, sizeUnits: 'pixels', opacity: 0.95 * a, billboard: true,
          onHover: (info) => { hovered = info.index >= 0 ? (info.object as Stn) : null; },
          updateTriggers: { getSize: px },
          parameters: ON_TOP,
        }));
        const named = placeLabels(zoom, px);
        if (named.length) {
          const la = Math.round(255 * clamp01((zoom - (LABEL_Z - 0.3)) / 0.5));
          out.push(new TextLayer<Stn>({
            id: 'stations-names', data: named, pickable: true,
            onHover: (info: PickingInfo) => { hovered = info.index >= 0 ? (info.object as Stn) : null; },
            getPosition: (d: Stn) => [d.lon, d.lat], getText: (d: Stn) => d.name,
            getPixelOffset: (d: Stn) => [(d.kind === 'su' ? 1.95 : 1) * px / 2 + 6, 0],
            getTextAnchor: 'start', getAlignmentBaseline: 'center',
            getSize: 12, sizeUnits: 'pixels', fontFamily: FONT, fontWeight: 650, characterSet: 'auto',
            getColor: [240, 244, 250, la], background: true, getBackgroundColor: [12, 18, 30, Math.round(la * 0.72)],
            backgroundPadding: [5, 2, 5, 2], backgroundBorderRadius: 5,
            updateTriggers: { getColor: la, getBackgroundColor: la, getPixelOffset: px },
            parameters: ON_TOP,
          } as any));
        }
      }
      // hovered stop (or unlabelled station): its name
      if (hovered && !labels.includes(hovered)) {
        out.push(new TextLayer<Stn>({
          id: 'stations-hover', data: [hovered],
          getPosition: (d: Stn) => [d.lon, d.lat], getText: (d: Stn) => d.name, getPixelOffset: [0, -16],
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          getSize: 12.5, sizeUnits: 'pixels', fontFamily: FONT, fontWeight: 650, characterSet: 'auto',
          getColor: [255, 255, 255, 255], background: true, getBackgroundColor: [12, 18, 30, 220],
          backgroundPadding: [6, 3, 6, 3], backgroundBorderRadius: 6,
          parameters: ON_TOP,
        } as any));
      }
      return out;
    },

    meta(): LayerMeta {
      const u = rail.filter((s) => s.kind === 'u' || s.kind === 'su').length;
      const s = rail.filter((x) => x.kind === 's' || x.kind === 'su').length;
      return {
        updated, stale: false, error,
        summary: all.length ? `${u} U-Bahn · ${s} S-Bahn stations · ${stops.length.toLocaleString('en')} stops` : 'loading the timetable…',
        legend: [
          { color: U_BLUE, label: 'U-Bahn station', count: u },
          { color: S_GREEN, label: 'S-Bahn station', count: s },
          { color: '#d62828', label: 'Tram / bus stop (from zoom 15.5)', count: stops.length },
        ],
      };
    },

    /** A tap on a station opens its departures (ui/search.ts listens); no info card. */
    select(info: PickingInfo) {
      const id = info.layer?.id;
      if (id !== 'stations-icons' && id !== 'stations-stops' && id !== 'stations-names') return null;
      const s = info.object as Stn | undefined;
      if (s) window.dispatchEvent(new CustomEvent('lb:open-station', { detail: { id: s.id } }));
      return null;
    },
  };
  void retry;
  return controller;
}
