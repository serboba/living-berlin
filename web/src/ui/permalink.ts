// Shareable camera in the URL hash: #lat,lon,zoom,bearing,pitch (e.g. #52.5163,13.3777,16.4,84,68).
// Read once before the map is created (so a shared link opens on that view, not the default), rewritten with
// history.replaceState shortly after the camera settles. Writing waits while something else drives the camera
// (follow, fly-through, ambient mode, a guided tour flight): those move it every frame and would only churn the URL.
// Idea from Living Boston web/src/main.ts (MIT, © 2026 Living Boston contributors).
import type maplibregl from 'maplibre-gl';

export interface CameraView { center: [number, number]; zoom: number; bearing: number; pitch: number }

const num = (s: string | undefined) => (s != null && s !== '' && Number.isFinite(+s) ? +s : NaN);

/** Parse "#lat,lon,zoom,bearing,pitch" (bearing/pitch optional). Also accepts MapLibre's own "#zoom/lat/lon/bearing/pitch",
 *  which older shared links used. Null when the hash is not a camera or lies outside the Berlin area. */
export function parseCameraHash(hash: string): CameraView | null {
  const h = hash.replace(/^#/, '').trim();
  if (!h) return null;
  let lat: number, lon: number, zoom: number, bearing: number, pitch: number;
  if (h.includes(',')) {
    const p = h.split(',');
    [lat, lon, zoom, bearing, pitch] = [num(p[0]), num(p[1]), num(p[2]), num(p[3]), num(p[4])];
  } else if (h.includes('/')) {
    const p = h.split('/');
    [zoom, lat, lon, bearing, pitch] = [num(p[0]), num(p[1]), num(p[2]), num(p[3]), num(p[4])];
  } else return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // the map is bounded to Berlin and its surroundings; anything else is a typo or a different site's link
  if (lat < 52.0 || lat > 53.0 || lon < 12.5 || lon > 14.4) return null;
  return {
    center: [lon, lat],
    zoom: Number.isFinite(zoom) ? Math.min(20, Math.max(8, zoom)) : 13.5,
    bearing: Number.isFinite(bearing) ? ((((bearing + 180) % 360) + 360) % 360) - 180 : 0,
    pitch: Number.isFinite(pitch) ? Math.min(80, Math.max(0, pitch)) : 60,
  };
}

export function formatCameraHash(map: maplibregl.Map): string {
  const c = map.getCenter();
  const b = Math.round(map.getBearing()), p = Math.round(map.getPitch());
  return `#${c.lat.toFixed(5)},${c.lng.toFixed(5)},${map.getZoom().toFixed(2)},${b === 0 ? 0 : b},${p}`;
}

/** Keep the hash in step with the camera. `busy()` true = something else is driving the camera; don't write now. */
export function syncCameraHash(map: maplibregl.Map, busy: () => boolean, delayMs = 700): void {
  let timer = 0;
  const write = () => {
    timer = 0;
    if (busy() || map.isMoving()) { timer = window.setTimeout(write, 1500); return; }
    const next = formatCameraHash(map);
    if (next !== location.hash) history.replaceState(history.state, '', `${location.pathname}${location.search}${next}`);
  };
  map.on('moveend', () => { clearTimeout(timer); timer = window.setTimeout(write, delayMs); });
  // A hash typed or pasted into the address bar of an open tab: go there.
  window.addEventListener('hashchange', () => {
    const v = parseCameraHash(location.hash);
    if (v && location.hash !== formatCameraHash(map)) map.flyTo({ ...v, speed: 1.2, essential: false });
  });
}
