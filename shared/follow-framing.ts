// Follow-camera framing, shared by the Three.js engine and the classic MapLibre app.
//
// Pressing Follow should give the same picture from any starting view: the whole vehicle (the full train for U-Bahn,
// S-Bahn and trams) at roughly a third of the width of the map area the cards leave free, seen three-quarters from
// behind at a pleasant pitch, with enough street or track around it to see where it is. These functions turn a vehicle
// length and a viewport into that target scale; each app turns the scale into its own camera (a distance for the
// engine's orbit camera, a zoom level for MapLibre).

export interface Inset { left: number; right: number; top: number; bottom: number }

/** What a followed thing tells the camera about itself (read each frame; null = unknown). */
export interface FollowTarget {
  /** Length on the ground in metres (a train's whole consist). */
  lengthM: number;
  /** Direction of travel, compass degrees; null when standing or unknown. */
  heading: number | null;
  /** Height above the ground in metres as drawn (aircraft). */
  altM?: number;
  air?: boolean;
}

export interface FramingInput {
  /** Length of the whole vehicle in metres (the full consist for a train). */
  lengthM: number;
  /** Canvas size in CSS px. */
  viewW: number; viewH: number;
  /** Px of the canvas covered by cards/panels on each side; the vehicle is framed in what is left. */
  inset?: Partial<Inset>;
  /** Camera pitch, degrees from straight down (MapLibre's convention; the engine's tilt above the horizon is 90 - this). */
  pitchDeg?: number;
  /** Angle between the camera's bearing and the vehicle's heading (55 = from behind and to the side). */
  viewAngleDeg?: number;
  /** Aircraft: framed from further away, with more sky and ground around it. */
  air?: boolean;
}

export interface Framing {
  /** Target scale: metres per CSS px at the vehicle. */
  mpp: number;
  /** Metres per px the visitor may zoom between while following (closest, furthest). */
  range: [number, number];
  /** Centre of the free map area, in px from the canvas centre (+x right, +y down): where the vehicle should sit. */
  offset: [number, number];
  /** Size of the free map area, px. */
  visW: number; visH: number;
  /** Share of the free width the vehicle takes on screen at `mpp`. */
  share: number;
}

/** The vehicle takes about a third of the free width (the brief: 25-40 %). */
export const FOLLOW_SHARE = 0.32;
/** ...but never more than this share of the free height (phones in portrait, a tall card on a short window). */
export const FOLLOW_MAX_HEIGHT_SHARE = 0.42;
/** Ground metres the free width shows at least, so a bus (about a quarter of it) still has its street around it. */
export const FOLLOW_MIN_CONTEXT_M = 36;
/** Aircraft fly hundreds of metres up: they get more room (sky and the ground below) and a smaller share. */
export const FOLLOW_AIR_SHARE = 0.18;
export const FOLLOW_AIR_MIN_CONTEXT_M = 520;
/** Pitch while following (degrees from straight down) and the band a visitor's own pitch is kept within. */
export const FOLLOW_PITCH = 60;
export const FOLLOW_PITCH_RANGE: [number, number] = [55, 65];
export const FOLLOW_AIR_PITCH = 55;
/** The camera looks this far off the direction of travel: from behind and to the side, the length of the train in view. */
export const FOLLOW_VIEW_ANGLE = 55;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const rad = (d: number) => (d * Math.PI) / 180;

/** Free map area left by the cards: its size and its centre relative to the canvas centre. */
export function freeArea(viewW: number, viewH: number, inset: Partial<Inset> = {}) {
  const l = clamp(inset.left ?? 0, 0, viewW * 0.7), r = clamp(inset.right ?? 0, 0, viewW * 0.7);
  const t = clamp(inset.top ?? 0, 0, viewH * 0.7), b = clamp(inset.bottom ?? 0, 0, viewH * 0.7);
  // a card wider than the view still leaves something: never frame in less than 30 % of either side
  const visW = Math.max(viewW * 0.3, viewW - l - r), visH = Math.max(viewH * 0.3, viewH - t - b);
  const mx = (viewW - visW) / 2, my = (viewH - visH) / 2;
  const offset: [number, number] = [clamp((l - r) / 2, -mx, mx), clamp((t - b) / 2, -my, my)];
  return { visW, visH, offset };
}

/** How long the vehicle looks on screen, in ground metres, seen `viewAngleDeg` off its axis at `pitchDeg`:
 *  the side-on part keeps its length, the along-the-view part is foreshortened by the pitch. */
export function apparentLength(lengthM: number, viewAngleDeg: number, pitchDeg: number): number {
  const a = rad(viewAngleDeg), p = rad(clamp(pitchDeg, 0, 89));
  return lengthM * Math.hypot(Math.sin(a), Math.cos(a) * Math.cos(p));
}

/** Target scale for following a vehicle of `lengthM` in a `viewW` x `viewH` canvas with cards covering `inset`. */
export function frameVehicle(inp: FramingInput): Framing {
  const air = !!inp.air;
  const pitch = inp.pitchDeg ?? (air ? FOLLOW_AIR_PITCH : FOLLOW_PITCH);
  const { visW, visH, offset } = freeArea(Math.max(1, inp.viewW), Math.max(1, inp.viewH), inp.inset);
  const L = Math.max(1, Number.isFinite(inp.lengthM) ? inp.lengthM : 12);
  // the length on screen, and its height: with a sideways view the train runs mostly across the screen
  const along = apparentLength(L, inp.viewAngleDeg ?? FOLLOW_VIEW_ANGLE, pitch);
  const tall = L * Math.cos(rad(inp.viewAngleDeg ?? FOLLOW_VIEW_ANGLE)) * Math.cos(rad(pitch));
  const share = air ? FOLLOW_AIR_SHARE : FOLLOW_SHARE;
  const mpp = Math.max(along / (share * visW), tall / (FOLLOW_MAX_HEIGHT_SHARE * visH), (air ? FOLLOW_AIR_MIN_CONTEXT_M : FOLLOW_MIN_CONTEXT_M) / visW);
  // the visitor may zoom in until the vehicle fills most of the free width, and out to a wide neighbourhood view
  // (a few blocks around a train; a wider stretch of the city under an aircraft)
  const range: [number, number] = [Math.min(mpp, along / (0.85 * visW)), Math.max(mpp * (air ? 8 : 10), air ? 20 : 4)];
  return { mpp, range, offset, visW, visH, share: along / mpp / visW };
}

/** Engine orbit camera: distance from the focus that gives `mpp` metres per px (vertical field of view `fovDeg`). */
export function distForMpp(mpp: number, viewH: number, fovDeg: number): number {
  return (mpp * viewH) / (2 * Math.tan(rad(fovDeg) / 2));
}
export function mppForDist(dist: number, viewH: number, fovDeg: number): number {
  return (dist * 2 * Math.tan(rad(fovDeg) / 2)) / viewH;
}

/** MapLibre (512 px tiles, Web Mercator): zoom that gives `mpp` metres per CSS px at latitude `lat`, and back. */
const EARTH = 40075016.686;
export function zoomForMpp(mpp: number, lat: number): number {
  return Math.log2((EARTH * Math.cos(rad(lat))) / (512 * mpp));
}
export function mppForZoom(zoom: number, lat: number): number {
  return (EARTH * Math.cos(rad(lat))) / (512 * 2 ** zoom);
}

/** Wrap `a` (degrees) to within 180 of `ref`, so easing between them takes the short way round. */
export function nearAngle(a: number, ref: number): number {
  return ref + ((((a - ref) % 360) + 540) % 360) - 180;
}

/** Camera bearing for following a vehicle heading `headingDeg`: `angle` degrees off its direction of travel, on
 *  whichever side is the shorter turn from the current bearing. Returned within 180 of `currentDeg`. */
export function followBearing(currentDeg: number, headingDeg: number, angle = FOLLOW_VIEW_ANGLE): number {
  const a = nearAngle(headingDeg + angle, currentDeg), b = nearAngle(headingDeg - angle, currentDeg);
  return Math.abs(a - currentDeg) <= Math.abs(b - currentDeg) ? a : b;
}

/** A pitch for following: the visitor's own if it is in the pleasant band, else the nearest edge of it. */
export function followPitch(currentDeg: number, air = false): number {
  if (air) return clamp(currentDeg, 45, FOLLOW_PITCH_RANGE[0]);
  return clamp(currentDeg, FOLLOW_PITCH_RANGE[0], FOLLOW_PITCH_RANGE[1]);
}

/** Engine (x east, z south): what to add to the vehicle's position to get the orbit focus, so that the vehicle shows
 *  `offset` px from the canvas centre, for a camera looking toward compass bearing `azDeg` at `tiltDeg` above the
 *  horizon. The engine's long lens is close to orthographic, so this linear estimate holds across the view. */
export function focusShift(offset: [number, number], mpp: number, azDeg: number, tiltDeg: number): [number, number] {
  const a = rad(azDeg), s = Math.max(0.2, Math.sin(rad(tiltDeg)));
  const [ox, oy] = offset;
  // right on screen = (cos a, sin a) on the ground; down on screen = toward the camera = -(sin a, -cos a), stretched by
  // 1/sin(tilt). vehicle = focus + right * ox * mpp - forward * oy * mpp / s, solved for the focus.
  return [-Math.cos(a) * ox * mpp + (Math.sin(a) * oy * mpp) / s, -Math.sin(a) * ox * mpp - (Math.cos(a) * oy * mpp) / s];
}

/** MapLibre: px a point `altM` above the map centre shows above it on screen (pinhole camera, the centre at
 *  `viewH / 2 / tan(fov / 2)` px from the eye). Used to keep an aircraft, not the ground under it, in frame. */
export function liftPx(altM: number, mpp: number, pitchDeg: number, viewH: number, fovDeg = 36.87): number {
  if (!(altM > 0)) return 0;
  const D = viewH / 2 / Math.tan(rad(fovDeg) / 2), A = altM / mpp, p = rad(pitchDeg);
  const den = Math.max(D * 0.2, D - A * Math.cos(p));
  return (D * A * Math.sin(p)) / den;
}

/** Furthest-in scale at which the camera of a MapLibre view still sits well above an aircraft at `altM`. */
export function airMinMpp(altM: number, viewH: number, pitchDeg: number, fovDeg = 36.87): number {
  if (!(altM > 0)) return 0;
  const D = viewH / 2 / Math.tan(rad(fovDeg) / 2);
  // camera height above the centre is D * mpp * cos(pitch); keep it at least 2.2 x the altitude
  return (2.2 * altM) / (D * Math.max(0.15, Math.cos(rad(pitchDeg))));
}
