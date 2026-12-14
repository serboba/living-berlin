// Cinematic camera paths for the engine's orbit camera (x, z, dist, az, tilt): the classic map's per-stop tour shots
// (shared/tours.ts zoom/pitch/bearing) as engine poses, a flight between two poses that rises over the city and comes
// down onto the next shot, a slow orbit while a stop is read, the whole of a tour played as one film, and the
// "Look from here" pose of a viewpoint (the eye at its viewing height, looking along a bearing).
// Pure: no DOM, no three.js, so the paths are unit tested (tests/engine-extras.test.ts). player.ts drives the rig.
import { toX, toZ } from '../../../../shared/geo.ts';
import { geoToPose, type CamPose } from './permalink.ts';

export type { CamPose } from './permalink.ts';
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Smooth start and stop (quintic smootherstep): no jolt when a flight begins or lands. */
export const ease = (t: number) => { const x = clamp(t, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
/** The shortest turn from a to b, in degrees (-180..180]. */
export const turn = (a: number, b: number) => { const d = ((((b - a) % 360) + 540) % 360) - 180; return d === -180 ? 180 : d; };

/** A classic tour shot (lon, lat, MapLibre zoom/pitch/bearing) as an engine pose for a view `viewH` px tall. */
export function shotPose(s: { lon: number; lat: number; zoom: number; pitch: number; bearing: number }, viewH: number): CamPose {
  return geoToPose({ lat: s.lat, lon: s.lon, zoom: s.zoom, bearing: s.bearing, pitch: s.pitch }, viewH);
}

/** How long a flight from a to b takes (s): longer for farther and for bigger changes of scale. */
export function flightSeconds(a: CamPose, b: CamPose): number {
  const d = Math.hypot(b.x - a.x, b.z - a.z), zr = Math.abs(Math.log(b.dist / a.dist));
  return clamp(2.6 + Math.log10(1 + d / 300) * 1.5 + zr * 0.45, 2.6, 9);
}
/** How far the camera pulls back in the middle of a flight (m): enough to see both ends when they are far apart. */
export const hopFor = (a: CamPose, b: CamPose) => Math.max(0, Math.hypot(b.x - a.x, b.z - a.z) * 0.95 - Math.max(a.dist, b.dist)) * 0.75;

/** The pose a fraction `t` (0..1) of the way through a flight from a to b. */
export function flightPose(a: CamPose, b: CamPose, t: number, hop = hopFor(a, b)): CamPose {
  const e = ease(t), arc = Math.sin(clamp(t, 0, 1) * Math.PI) ** 2;
  // the position leads the turn a little, so the camera looks where it is going and settles onto the shot
  const ep = ease(clamp(t * 1.08, 0, 1)), L = (x: number, y: number) => x + (y - x) * ep;
  return {
    x: L(a.x, b.x), z: L(a.z, b.z),
    dist: Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * e) + arc * hop,
    az: a.az + turn(a.az, b.az) * e,
    // look down a little more while high over the city
    tilt: clamp(a.tilt + (b.tilt - a.tilt) * e + arc * Math.min(14, hop / 400), 12, 89),
  };
}

/** Holding a stop: a slow orbit (degrees a second) and a gentle push in over `T` seconds. */
export function holdPose(b: CamPose, s: number, T: number, orbit: number): CamPose {
  const k = T > 0 ? clamp(s / T, 0, 1) : 1;
  return { ...b, az: b.az + orbit * s, dist: b.dist * (1 - 0.1 * ease(k)) };
}

export interface FilmSeg { kind: 'fly' | 'hold'; stop: number; t0: number; T: number; a: CamPose; b: CamPose; hop: number }
export interface Film { segs: FilmSeg[]; T: number; orbit: number }

/** A whole tour as one film: from `start`, fly to each shot and hold it (`hold` seconds, or one per stop) while orbiting. */
export function planFilm(start: CamPose, shots: CamPose[], hold: number | number[], orbit = 2): Film {
  const segs: FilmSeg[] = []; let t = 0, at = start;
  shots.forEach((b, i) => {
    const T = flightSeconds(at, b), H = Array.isArray(hold) ? hold[i] ?? 12 : hold;
    segs.push({ kind: 'fly', stop: i, t0: t, T, a: at, b, hop: hopFor(at, b) }); t += T;
    segs.push({ kind: 'hold', stop: i, t0: t, T: H, a: b, b, hop: 0 }); t += H;
    at = holdPose(b, H, H, orbit);
  });
  return { segs, T: t, orbit };
}

/** Where the film is at `t` seconds: the pose, which stop, flying or holding, and whether it has ended. */
export function filmAt(f: Film, t: number): { pose: CamPose; stop: number; kind: 'fly' | 'hold'; done: boolean } {
  if (!f.segs.length) throw new Error('empty film');
  const s = f.segs.find((g) => t < g.t0 + g.T) ?? f.segs[f.segs.length - 1], u = clamp(t - s.t0, 0, s.T);
  const pose = s.kind === 'fly' ? flightPose(s.a, s.b, s.T ? u / s.T : 1, s.hop) : holdPose(s.b, u, s.T, f.orbit);
  return { pose, stop: s.stop, kind: s.kind, done: t >= f.T };
}

/** How long to hold a stop: long enough to skim its text (about 4.5 words a second on top of 6 s), 9–24 s. */
export const readSeconds = (text: string | null | undefined) => clamp(6 + (text ?? '').split(/\s+/).filter(Boolean).length / 4.5, 9, 24);

/**
 * "Look from here": the camera's eye at a viewpoint, `eyeM` above the ground, looking along `look` (compass bearing)
 * slightly down. The orbit camera sits `dist` back from its focus, so the focus is put out ahead along the bearing.
 */
export function lookFromPose(v: { lon: number; lat: number; eyeM: number; look: number }, tilt = 13): CamPose {
  const t = (clamp(tilt, 12, 60) * Math.PI) / 180, a = (v.look * Math.PI) / 180, dist = Math.max(30, v.eyeM) / Math.sin(t), r = Math.cos(t) * dist;
  return { x: toX(v.lon) + Math.sin(a) * r, z: toZ(v.lat) - Math.cos(a) * r, dist, az: ((v.look % 360) + 360) % 360, tilt: clamp(tilt, 12, 60) };
}

/** Where the eye of a pose is (x, z, height above the focus), the inverse of lookFromPose. */
export function eyeOf(p: CamPose): { x: number; z: number; up: number } {
  const t = (p.tilt * Math.PI) / 180, a = (p.az * Math.PI) / 180;
  return { x: p.x - Math.sin(a) * Math.cos(t) * p.dist, z: p.z + Math.cos(a) * Math.cos(t) * p.dist, up: Math.sin(t) * p.dist };
}

/** A viewpoint seen from outside: a three-quarter view of it with the city beyond, looking along `look`. */
export const overviewPose = (v: { lon: number; lat: number; look: number; eyeM: number }): CamPose =>
  ({ x: toX(v.lon), z: toZ(v.lat), dist: clamp(900 + v.eyeM * 4, 900, 2400), az: ((v.look % 360) + 360) % 360, tilt: 30 });
