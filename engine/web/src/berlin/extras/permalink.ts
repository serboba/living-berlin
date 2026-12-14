// Shareable camera links for the engine: the classic map's #lat,lon,zoom,bearing,pitch (web/src/ui/permalink.ts), so
// one link opens the same place in both apps, mapped onto the engine's orbit camera (x, z, dist, az, tilt).
// Also opens the two older forms: MapLibre's own #zoom/lat/lon/bearing/pitch (the classic app's first links) and the
// engine's metric #x,z,dist,az,tilt (what this page wrote before December 2026).
// Pure: no DOM, no engine imports beyond the metric frame, so it runs in the unit tests (tests/engine-extras.test.ts).
import { toLat, toLon, toX, toZ } from '../../../../shared/geo.ts';

/** The engine camera: compass bearing it looks toward, degrees above the horizon, metres from the focus. */
export interface CamPose { x: number; z: number; dist: number; az: number; tilt: number }
/** A MapLibre-style view: zoom on 512 px tiles, bearing clockwise from north, pitch from straight down. */
export interface GeoView { lat: number; lon: number; zoom: number; bearing: number; pitch: number }

/** The engine camera's vertical field of view (engine/camera.ts CameraRig: PerspectiveCamera(20, ...)). */
export const FOV_DEG = 20;
const EARTH = 40075016.686;
const LAT0 = 52.52;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const num = (s: string | undefined) => (s != null && s.trim() !== '' && Number.isFinite(+s) ? +s : NaN);

/** Metres per screen pixel at a MapLibre zoom (512 px tiles). */
export const mppForZoom = (zoom: number, lat = LAT0) => (EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
export const zoomForMpp = (mpp: number, lat = LAT0) => Math.log2((EARTH * Math.cos((lat * Math.PI) / 180)) / (512 * mpp));
/** The orbit distance that shows the focus at `mpp` on a view `viewH` px tall (the engine's Engine.mpp, inverted). */
export const distForMpp = (mpp: number, viewH: number) => (mpp * viewH) / (2 * Math.tan((FOV_DEG * Math.PI) / 360));
export const mppForDist = (dist: number, viewH: number) => (dist * 2 * Math.tan((FOV_DEG * Math.PI) / 360)) / viewH;

/** A MapLibre view as the engine camera: the same place, scale at the centre, bearing and tilt. */
export function geoToPose(v: GeoView, viewH: number): CamPose {
  return {
    x: toX(v.lon), z: toZ(v.lat),
    dist: clamp(distForMpp(mppForZoom(v.zoom, v.lat), viewH), 220, 130000),
    az: ((v.bearing % 360) + 360) % 360,
    tilt: clamp(90 - v.pitch, 12, 89),
  };
}

/** The engine camera as a MapLibre view. */
export function poseToGeo(p: CamPose, viewH: number): GeoView {
  const lat = toLat(p.z), lon = toLon(p.x);
  return { lat, lon, zoom: zoomForMpp(mppForDist(p.dist, viewH), lat), bearing: ((((p.az + 180) % 360) + 360) % 360) - 180, pitch: clamp(90 - p.tilt, 0, 85) };
}

/** Berlin and its surroundings, generously: a link outside it is a typo or another site's. */
const inArea = (lat: number, lon: number) => lat >= 52.0 && lat <= 53.0 && lon >= 12.5 && lon <= 14.4;

/**
 * Read a camera link. Accepts:
 *  - "#52.5163,13.3777,16.4,84,68": lat, lon, zoom, bearing, pitch (bearing and pitch optional): the classic map's
 *  - "#16.4/52.5163/13.3777/84/68": MapLibre's hash
 *  - "#-250,40,2600,75,27": the engine's metric x, z, dist, az, tilt
 * Null when the hash is not a camera, or lies outside the Berlin area.
 */
export function parseCameraHash(hash: string, viewH: number): CamPose | null {
  const h = hash.replace(/^#/, '').trim();
  if (!h) return null;
  if (h.includes('/') && !h.includes(',')) {
    const [zoom, lat, lon, bearing, pitch] = h.split('/').map(num);
    return fromGeo(lat, lon, zoom, bearing, pitch, viewH);
  }
  if (!h.includes(',')) return null;
  const p = h.split(',').map(num);
  if (p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
  // degrees are small numbers inside the Berlin box, with a zoom (or nothing) after them; metres are anything else
  if (inArea(p[0], p[1]) && (p.length < 3 || !Number.isFinite(p[2]) || p[2] <= 24)) return fromGeo(p[0], p[1], p[2], p[3], p[4], viewH);
  const [x, z, dist, az, tilt] = p;
  if (p.length < 3 || !Number.isFinite(dist) || dist < 50) return null;
  if (Math.abs(x) > 60000 || Math.abs(z) > 60000) return null;
  return { x, z, dist: clamp(dist, 220, 130000), az: Number.isFinite(az) ? ((az % 360) + 360) % 360 : 0, tilt: Number.isFinite(tilt) ? clamp(tilt, 12, 89) : 40 };
}

function fromGeo(lat: number, lon: number, zoom: number, bearing: number, pitch: number, viewH: number): CamPose | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inArea(lat, lon)) return null;
  return geoToPose({ lat, lon, zoom: Number.isFinite(zoom) ? clamp(zoom, 8, 20) : 13.5, bearing: Number.isFinite(bearing) ? bearing : 0, pitch: Number.isFinite(pitch) ? clamp(pitch, 0, 85) : 60 }, viewH);
}

/** The link for a camera pose, in the classic map's form (so it opens in both apps). */
export function formatCameraHash(p: CamPose, viewH: number): string {
  const g = poseToGeo(p, viewH), b = Math.round(g.bearing);
  return `#${g.lat.toFixed(5)},${g.lon.toFixed(5)},${g.zoom.toFixed(2)},${b === 0 ? 0 : b},${Math.round(g.pitch)}`;
}
