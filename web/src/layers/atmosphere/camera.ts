// A pinhole model of the MapLibre camera in local metres, enough to place clouds and project precipitation.
import type maplibregl from 'maplibre-gl';

export const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320; // metres per degree lon at Berlin
export const KY = 110_574; // metres per degree lat
export const ORIGIN = { lon: 13.405, lat: 52.52 };

export const toXY = (lon: number, lat: number): [number, number] => [(lon - ORIGIN.lon) * KX, (lat - ORIGIN.lat) * KY];
export const toLonLat = (x: number, y: number): [number, number] => [ORIGIN.lon + x / KX, ORIGIN.lat + y / KY];

type V3 = [number, number, number];

export interface Cam {
  /** Camera position: local metres east/north of ORIGIN, and altitude in metres. */
  x: number; y: number; alt: number;
  /** Map centre in local metres. */
  cx: number; cy: number;
  bearing: number; pitch: number; zoom: number;
  /** Focal length in CSS px, viewport size in CSS px. */
  f: number; w: number; h: number;
  fwd: V3; right: V3; up: V3;
}

export function cameraOf(map: maplibregl.Map): Cam {
  const c = map.getCenter();
  const zoom = map.getZoom(), pitch = map.getPitch(), bearing = map.getBearing();
  const canvas = map.getCanvas();
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  const fovDeg = typeof (map as any).getVerticalFieldOfView === 'function' ? (map as any).getVerticalFieldOfView() : 36.87;
  const f = (h / 2) / Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const mpp = (40075016.686 * Math.cos((c.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
  const dist = f * mpp;
  const p = (pitch * Math.PI) / 180, b = (bearing * Math.PI) / 180;
  const [cx, cy] = toXY(c.lng, c.lat);
  const fwd: V3 = [Math.sin(b) * Math.sin(p), Math.cos(b) * Math.sin(p), -Math.cos(p)];
  const right: V3 = [Math.cos(b), -Math.sin(b), 0];
  const up: V3 = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return {
    x: cx - fwd[0] * dist, y: cy - fwd[1] * dist, alt: Math.max(1, -fwd[2] * dist),
    cx, cy, bearing, pitch, zoom, f, w, h, fwd, right, up,
  };
}

/** Project a camera-relative point (metres) to CSS px. Returns null behind the near plane. */
export function project(cam: Cam, px: number, py: number, pz: number, near = 0.3): [number, number, number] | null {
  const d = px * cam.fwd[0] + py * cam.fwd[1] + pz * cam.fwd[2];
  if (d < near) return null;
  const r = px * cam.right[0] + py * cam.right[1] + pz * cam.right[2];
  const u = px * cam.up[0] + py * cam.up[1] + pz * cam.up[2];
  return [cam.w / 2 + (cam.f * r) / d, cam.h / 2 - (cam.f * u) / d, d];
}

/** Camera-relative point at depth d along the ray through screen point (sx, sy). */
export function unproject(cam: Cam, sx: number, sy: number, d: number): V3 {
  const a = (sx - cam.w / 2) / cam.f, b = -(sy - cam.h / 2) / cam.f;
  return [
    d * (cam.fwd[0] + a * cam.right[0] + b * cam.up[0]),
    d * (cam.fwd[1] + a * cam.right[1] + b * cam.up[1]),
    d * (cam.fwd[2] + a * cam.right[2] + b * cam.up[2]),
  ];
}
