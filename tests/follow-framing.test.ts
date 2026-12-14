import { describe, expect, it } from 'vitest';
import {
  airMinMpp, apparentLength, distForMpp, focusShift, followBearing, followPitch, frameVehicle, freeArea, liftPx,
  mppForDist, mppForZoom, nearAngle, zoomForMpp, FOLLOW_VIEW_ANGLE,
} from '../shared/follow-framing.ts';
import { consistFor, consistLength } from '../shared/transit.ts';

const DESKTOP = { viewW: 1440, viewH: 900 };
const CARD_RIGHT = { right: 16 + 318 + 8 }; // the engine's details panel
const LAT = 52.52;
/** Share of the free width the vehicle takes on screen at the framed scale. */
const shareOf = (lengthM: number, view = DESKTOP, inset = {}) => frameVehicle({ lengthM, ...view, inset }).share;

describe('follow framing: vehicle length + viewport + card inset -> scale', () => {
  it('a U-Bahn train takes about a third of the free width', () => {
    for (const name of ['U2', 'U5', 'U8']) {
      const L = consistLength(consistFor('ubahn', name));
      const s = shareOf(L);
      expect(s).toBeGreaterThanOrEqual(0.25);
      expect(s).toBeLessThanOrEqual(0.4);
    }
  });

  it('S-Bahn, tram and bus are framed whole, at 25-40 % of the width', () => {
    for (const [mode, name] of [['sbahn', 'S41'], ['tram', 'M10'], ['bus', '100']] as const) {
      const L = consistLength(consistFor(mode, name));
      const s = shareOf(L);
      expect(s, `${mode} ${L} m`).toBeGreaterThanOrEqual(0.24);
      expect(s, `${mode} ${L} m`).toBeLessThanOrEqual(0.4);
    }
  });

  it('keeps surroundings: the free width always shows a street-sized stretch of ground', () => {
    const f = frameVehicle({ lengthM: 4, ...DESKTOP });
    expect(f.mpp * f.visW).toBeGreaterThanOrEqual(36);
  });

  it('frames in the area the card leaves free and moves the vehicle into its middle', () => {
    const open = frameVehicle({ lengthM: 98, ...DESKTOP, inset: CARD_RIGHT });
    const bare = frameVehicle({ lengthM: 98, ...DESKTOP });
    expect(open.visW).toBe(DESKTOP.viewW - CARD_RIGHT.right);
    expect(open.offset[0]).toBeCloseTo(-CARD_RIGHT.right / 2);
    expect(open.offset[1]).toBe(0);
    // less room: a slightly wider scale, still the same share of the free width
    expect(open.mpp).toBeGreaterThan(bare.mpp * 0.99 * (DESKTOP.viewW / open.visW) * 0.99);
    expect(open.share).toBeCloseTo(bare.share, 5);
  });

  it('a phone in portrait with the bottom sheet still fits the whole train', () => {
    const phone = { viewW: 390, viewH: 844 }, sheet = { bottom: 844 * 0.52 };
    const L = consistLength(consistFor('sbahn', 'S1'));
    const f = frameVehicle({ lengthM: L, ...phone, inset: sheet });
    expect(f.offset[1]).toBeLessThan(0); // above the sheet
    const onScreen = apparentLength(L, FOLLOW_VIEW_ANGLE, 60) / f.mpp;
    expect(onScreen).toBeLessThanOrEqual(0.4 * f.visW + 1e-6);
  });

  it('does not depend on where the camera was: too close and too far give the same target', () => {
    // the framing takes no current zoom at all; the zoom only enters through pitch, which is clamped into the band
    const a = frameVehicle({ lengthM: 98, ...DESKTOP, pitchDeg: followPitch(80) });
    const b = frameVehicle({ lengthM: 98, ...DESKTOP, pitchDeg: followPitch(0) });
    expect(zoomForMpp(a.mpp, LAT)).toBeGreaterThan(15.5);
    expect(zoomForMpp(a.mpp, LAT)).toBeLessThan(18.5);
    expect(Math.abs(zoomForMpp(a.mpp, LAT) - zoomForMpp(b.mpp, LAT))).toBeLessThan(0.5);
  });

  it('zoom range: the visitor may zoom in until the train fills most of the width, and out a fair way', () => {
    const f = frameVehicle({ lengthM: 98, ...DESKTOP });
    expect(f.range[0]).toBeLessThanOrEqual(f.mpp);
    expect(f.range[1]).toBeGreaterThanOrEqual(f.mpp * 6);
    expect(apparentLength(98, FOLLOW_VIEW_ANGLE, 60) / f.range[0]).toBeLessThanOrEqual(0.85 * f.visW + 1e-6);
  });

  it('aircraft are framed from further out', () => {
    const plane = frameVehicle({ lengthM: 40, ...DESKTOP, air: true });
    const bus = frameVehicle({ lengthM: 40, ...DESKTOP });
    expect(plane.mpp).toBeGreaterThan(bus.mpp);
    expect(plane.mpp * plane.visW).toBeGreaterThanOrEqual(500);
  });
});

describe('follow framing: camera conversions', () => {
  it('engine distance <-> metres per px round-trip', () => {
    const d = distForMpp(0.25, 900, 20);
    expect(mppForDist(d, 900, 20)).toBeCloseTo(0.25, 10);
    // a 20 degree long lens at 900 px: 0.25 m/px is about 640 m away
    expect(d).toBeGreaterThan(600);
    expect(d).toBeLessThan(680);
  });

  it('MapLibre zoom <-> metres per px round-trip', () => {
    expect(mppForZoom(zoomForMpp(0.3, LAT), LAT)).toBeCloseTo(0.3, 10);
    // zoom 16 at Berlin is about 0.73 m per CSS px (512 px tiles)
    expect(mppForZoom(16, LAT)).toBeCloseTo(0.727, 2);
  });

  it('bearing: three-quarters behind the direction of travel, the short way round from the current one', () => {
    const A = FOLLOW_VIEW_ANGLE;
    expect(followBearing(0, 90)).toBe(90 - A);
    expect(followBearing(180, 90)).toBe(90 + A);
    expect(followBearing(350, 10)).toBe(370 - A); // 10 - A, unwrapped near 350
    expect(followBearing(10, 350, 30)).toBe(20); // 350 + 30 = 20, the short way from 10
    expect(Math.abs(nearAngle(followBearing(-170, 170), -170) + 170)).toBeLessThanOrEqual(180);
  });

  it('pitch is kept in the 55-65 band', () => {
    expect(followPitch(80)).toBe(65);
    expect(followPitch(0)).toBe(55);
    expect(followPitch(60)).toBe(60);
  });

  it('engine focus shift puts the vehicle at the card-free offset', () => {
    // looking north (az 0): a vehicle to the right of centre means the focus is west of it
    const [dx, dz] = focusShift([100, 0], 1, 0, 30);
    expect(dx).toBeCloseTo(-100);
    expect(dz).toBeCloseTo(0);
    // below centre = nearer the camera (south of the focus, +z): the focus is north of the vehicle, stretched by 1/sin(tilt)
    const [ex, ez] = focusShift([0, 100], 1, 0, 30);
    expect(ex).toBeCloseTo(0);
    expect(ez).toBeCloseTo(-200);
    // looking east (az 90): right of centre is south
    const [fx, fz] = focusShift([100, 0], 1, 90, 30);
    expect(fx).toBeCloseTo(0);
    expect(fz).toBeCloseTo(-100);
  });

  it('free area of an empty inset is the whole canvas', () => {
    expect(freeArea(1000, 600)).toEqual({ visW: 1000, visH: 600, offset: [0, 0] });
  });

  it('aircraft lift: nothing on the ground, more for higher planes, and the camera stays above them', () => {
    expect(liftPx(0, 1, 50, 900)).toBe(0);
    const lo = liftPx(300, 2, 50, 900), hi = liftPx(900, 2, 50, 900);
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeGreaterThan(lo);
    const mpp = airMinMpp(1000, 900, 55);
    const D = 900 / 2 / Math.tan((36.87 * Math.PI) / 360);
    expect(D * mpp * Math.cos((55 * Math.PI) / 180)).toBeGreaterThanOrEqual(2.2 * 1000 - 1e-6);
  });
});
