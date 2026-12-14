// Aerial photos of Berlin, 1953: the city eight years before the Wall, when the sector border was still open
// (Geoportal Berlin "Luftbilder 1953, Maßstab 1:22 000", WMS https://gdi.berlin.de/services/wms/luftbild_1953_22,
// layer c_luftbilder_1953_22_raster, dl-de/zero-2.0). A companion of the Berlin Wall layer (wall.ts): off by default,
// drawn on the ground under the 3D buildings from zoom 12, so the Wall's 1989 course can be compared with the
// city of 1953. (Geoportal Berlin also lists 1989/1990 flights, but only as footprint indexes, without imagery.)
// The WMS is a tile source like the base map: the browser loads 256 px tiles straight from gdi.berlin.de.
import type maplibregl from 'maplibre-gl';
import type { LayerController, LayerMeta } from '../../core/types.ts';
import { overlayBeforeId } from '../../map/style.ts';

const SRC = 'aerial-1953';
const WMS = 'https://gdi.berlin.de/services/wms/luftbild_1953_22?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=c_luftbilder_1953_22_raster&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg';

export default function createAerial1953(): LayerController {
  let map: maplibregl.Map | null = null;
  let shownAt: number | null = null;
  const meta: LayerMeta = { updated: null, stale: false, summary: 'Aerial photos of 1953 under the city (zoom in)' };

  function ensure(m: maplibregl.Map) {
    try {
      if (!m.getSource(SRC)) {
        m.addSource(SRC, {
          type: 'raster', tiles: [WMS], tileSize: 256, minzoom: 12, maxzoom: 18,
          bounds: [13.02, 52.31, 13.79, 52.69],
          attribution: 'Aerial photos 1953: Geoportal Berlin (dl-de/zero-2.0)',
        });
      }
      if (!m.getLayer(SRC)) {
        m.addLayer({
          id: SRC, type: 'raster', source: SRC, minzoom: 12,
          paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 0.85], 'raster-saturation': -1, 'raster-contrast': 0.08, 'raster-brightness-max': 0.72, 'raster-fade-duration': 200 },
          layout: { visibility: ctrl.visible ? 'visible' : 'none' },
        }, overlayBeforeId(m));
      }
    } catch (e) { console.warn('aerial 1953: style not ready', e); }
  }

  const ctrl: LayerController = {
    id: 'aerial1953',
    label: 'Aerial photos 1953',
    color: '#c9c2b4',
    group: 'City',
    visible: false,
    start(m) { map = m; if (ctrl.visible) ensure(m); },
    setVisible(v) {
      ctrl.visible = v;
      if (!map) return;
      if (v) { ensure(map); shownAt ??= Date.now(); }
      if (map.getLayer(SRC)) map.setLayoutProperty(SRC, 'visibility', v ? 'visible' : 'none');
    },
    onStyleLoad(m) { map = m; if (ctrl.visible) ensure(m); },
    meta: () => ({ ...meta, updated: shownAt }),
    deckLayers: () => [],
  };
  return ctrl;
}
