// Dev harness: a bare map + deck.gl overlay to preview one or more LayerControllers in isolation.
// Usage from a dev page:  createHarness([myController])
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { LayerController } from '../src/core/types.ts';
import { buildStyle, applyTimeOfDay } from '../src/map/style.ts';

export function createHarness(controllers: LayerController[], opts: { date?: Date } = {}) {
  const el = document.getElementById('map') ?? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'map' });
  Object.assign(el.style, { position: 'absolute', inset: '0' });
  document.body.style.margin = '0';
  const date = opts.date ?? (new URLSearchParams(location.search).get('t') ? new Date(new URLSearchParams(location.search).get('t')!) : new Date());
  const map = new maplibregl.Map({ container: el, style: buildStyle(date), center: [13.405, 52.52], zoom: 13.5, pitch: 60, bearing: -17, hash: true, maxPitch: 80 });
  const overlay = new MapboxOverlay({ interleaved: true, layers: [] });
  map.addControl(overlay as unknown as maplibregl.IControl);
  map.on('style.load', () => { applyTimeOfDay(map, date); controllers.forEach((c) => c.onStyleLoad?.(map)); });
  map.on('load', () => {
    controllers.forEach((c) => c.start(map));
    const frame = () => {
      overlay.setProps({ layers: controllers.filter((c) => c.visible).flatMap((c) => c.deckLayers(Date.now())) });
      requestAnimationFrame(frame);
    };
    frame();
  });
  (window as any).__map = map;
  return { map, overlay };
}
