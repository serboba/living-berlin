// Viewpoints: eight curated places to see the skyline from (shared/tours.ts), each a warm beam up to its viewing
// height with a ring on the ground. A tap opens the viewpoint card in the tours panel (ui/tours.ts, via the
// 'lb:viewpoint' event): sunset / golden hour from the real sun position, indicative opening hours, "Look from here".
import { ArcLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import { ADDITIVE, BEAM_EPS, FONT, NO_DEPTH, ON_TOP, isDark, registerLabels, requestLabels, smooth, type RGB, type RGBA } from './_city.ts';
import { VIEWPOINTS, sunStatus, type Viewpoint } from '../../ui/tour-data.ts';

const NIGHT: RGB = [255, 178, 102];
const DAY: RGB = [205, 105, 20];
/** Beam height on the map: the viewing height, but at least 60 m so low viewpoints still read as markers. */
const beamH = (v: Viewpoint) => Math.max(60, v.eyeM);

export default function createViewpointsLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let selected: string | null = null;
  let labelled: Viewpoint[] = [];
  let meta: LayerMeta = { updated: null, stale: false, summary: '' };

  const refreshMeta = () => {
    const s = sunStatus(Date.now());
    meta = {
      updated: Date.now(), stale: false,
      summary: `${VIEWPOINTS.length} viewpoints · ${s.headline}`,
      stats: { Viewpoints: VIEWPOINTS.length },
    };
  };
  refreshMeta();

  const ctrl: LayerController = {
    id: 'viewpoints',
    label: 'Viewpoints & sunset',
    color: '#ffb266',
    group: 'City',
    visible: true,
    start(m) {
      map = m;
      setInterval(refreshMeta, 30_000);
      registerLabels(m, {
        id: 'viewpoints', order: 1,
        candidates: () => (!ctrl.visible || !map || map.getZoom() < 11.5 ? [] : VIEWPOINTS.map((v) => ({ key: v.id, lon: v.lon, lat: v.lat, z: beamH(v), text: v.name, size: 12.5, alias: v.wiki ? [v.wiki.replace(/^\w+:/, '')] : undefined }))),
        onResult: (keys) => { labelled = VIEWPOINTS.filter((v) => keys.has(v.id)); },
      });
    },
    setVisible(v) { ctrl.visible = v; requestLabels(); },
    meta: () => meta,
    deckLayers(nowMs) {
      if (!ctrl.visible || !map) return [];
      const dark = isDark(nowMs);
      const c = dark ? NIGHT : DAY;
      const blend = (dark ? ADDITIVE : NO_DEPTH) as any;
      const pulse = 0.85 + 0.15 * Math.sin(nowMs / 900);
      const z = map.getZoom();
      const layers: Layer[] = [
        new ArcLayer<Viewpoint>({
          id: 'viewpoints-beams', data: VIEWPOINTS,
          getSourcePosition: (v) => [v.lon, v.lat, 0],
          getTargetPosition: (v) => [v.lon + BEAM_EPS, v.lat, beamH(v)],
          getSourceColor: (v) => [...c, v.id === selected ? 255 : 220] as RGBA,
          getTargetColor: [...c, 60] as RGBA,
          getHeight: 0, greatCircle: false,
          getWidth: (v) => (v.id === selected ? 3.5 : 2.2), widthUnits: 'pixels',
          parameters: blend,
          updateTriggers: { getSourceColor: [dark, selected], getTargetColor: dark, getWidth: selected },
        }),
        new ScatterplotLayer<Viewpoint>({
          id: 'viewpoints-ring', data: VIEWPOINTS,
          getPosition: (v) => [v.lon, v.lat],
          getRadius: 30, radiusUnits: 'meters', radiusMinPixels: 5, radiusMaxPixels: 22,
          filled: true, getFillColor: [...c, dark ? 50 : 40] as RGBA,
          stroked: true, getLineColor: [...c, Math.round(230 * pulse)] as RGBA, lineWidthMinPixels: 1.6,
          pickable: true,
          parameters: blend,
          updateTriggers: { getFillColor: dark, getLineColor: [dark, Math.round(pulse * 20)] },
        }),
        new ScatterplotLayer<Viewpoint>({
          id: 'viewpoints-tops', data: VIEWPOINTS,
          getPosition: (v) => [v.lon, v.lat, beamH(v)],
          getRadius: (v) => (v.id === selected ? 5 : 3.6), radiusUnits: 'pixels',
          getFillColor: dark ? [255, 226, 190, 255] : [...c, 255] as RGBA,
          stroked: true, getLineColor: dark ? [...c, 255] as RGBA : [255, 255, 255, 240], lineWidthMinPixels: 1,
          pickable: true, autoHighlight: true, highlightColor: [255, 255, 255, 230],
          parameters: dark ? (ADDITIVE as any) : NO_DEPTH,
          updateTriggers: { getFillColor: dark, getLineColor: dark, getRadius: selected },
        }),
      ];
      if (labelled.length) {
        layers.push(new TextLayer<Viewpoint>({
          id: 'viewpoints-labels', data: labelled,
          getPosition: (v) => [v.lon, v.lat, beamH(v)],
          getText: (v) => v.name,
          getSize: 12.5, sizeUnits: 'pixels', getPixelOffset: [0, -10],
          getColor: dark ? [255, 214, 170, 245] : [150, 70, 10, 255],
          fontFamily: FONT, fontWeight: 650, characterSet: 'auto',
          outlineWidth: 2, outlineColor: dark ? [8, 10, 18, 220] : [255, 255, 255, 235],
          fontSettings: { sdf: true, buffer: 4 },
          getTextAnchor: 'middle', getAlignmentBaseline: 'bottom',
          opacity: smooth((z - 11.5) / 0.6),
          parameters: ON_TOP,
          updateTriggers: { getColor: dark },
        }));
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      const id = info.layer?.id;
      if ((id !== 'viewpoints-ring' && id !== 'viewpoints-tops') || !info.object) return null;
      const v = info.object as Viewpoint;
      // The viewpoint card lives in the tours panel (it has buttons the info card doesn't): hand over and return no card.
      window.dispatchEvent(new CustomEvent('lb:viewpoint', { detail: { id: v.id } }));
      return null;
    },
    setSelected(k) { if (k) selected = null; },
  };
  // the tours panel tells us which viewpoint it shows (highlight)
  window.addEventListener('lb:viewpoint-shown', (e) => { selected = (e as CustomEvent<{ id: string | null }>).detail?.id ?? null; });
  return ctrl;
}
