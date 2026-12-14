// Living Berlin's engine extras (engine/web/src/berlin/extras): camera links and cinematic paths.
import { describe, expect, it } from 'vitest';
import { formatCameraHash, geoToPose, parseCameraHash, poseToGeo } from '../engine/web/src/berlin/extras/permalink.ts';
import { filmAt, flightPose, lookFromPose, eyeOf, planFilm, shotPose, turn, ease, readSeconds } from '../engine/web/src/berlin/extras/cine.ts';
import { toX, toZ } from '../engine/shared/geo.ts';
import { TOURS } from '../shared/tours.ts';
import { compass16, nextSunset } from '../engine/web/src/berlin/extras/sun.ts';

const H = 900;
describe('camera links', () => {
  it('opens a classic link at the same place, scale, bearing and tilt', () => {
    const p = parseCameraHash('#52.5163,13.3777,16.4,84,68', H)!;
    expect(p.x).toBeCloseTo(toX(13.3777), 3); expect(p.z).toBeCloseTo(toZ(52.5163), 3);
    expect(p.az).toBe(84); expect(p.tilt).toBe(22);
    const g = poseToGeo(p, H); expect(g.zoom).toBeCloseTo(16.4, 6); expect(g.pitch).toBe(68);
  });
  it('round-trips through the hash it writes', () => {
    const p = { x: -250, z: 40, dist: 2600, az: 75, tilt: 27 }, back = parseCameraHash(formatCameraHash(p, H), H)!;
    expect(Math.abs(back.x - p.x)).toBeLessThan(1); expect(Math.abs(back.z - p.z)).toBeLessThan(1); expect(back.dist / p.dist).toBeCloseTo(1, 2); expect(back.az).toBe(75); expect(back.tilt).toBe(27);
  });
  it('writes the classic form, bearings in -180..180', () => {
    expect(formatCameraHash({ x: 0, z: 0, dist: 2600, az: 300, tilt: 30 }, H)).toMatch(/^#52\.52000,13\.40500,\d+\.\d\d,-60,60$/);
  });
  it("opens MapLibre's hash and the engine's old metric one", () => {
    expect(parseCameraHash('#14.3/52.5172/13.3965/-22/62', H)!.az).toBe(338);
    expect(parseCameraHash('#-250,40,2600,75,27', H)).toEqual({ x: -250, z: 40, dist: 2600, az: 75, tilt: 27 });
  });
  it('defaults missing bearing and pitch, rejects junk and other cities', () => {
    expect(parseCameraHash('#52.52,13.40', H)!.tilt).toBe(30);
    for (const s of ['', '#', '#layers', '#40.7,-74.0,12', '#a,b,c', '#1,2']) expect(parseCameraHash(s, H)).toBeNull();
  });
  it('scales with the view height like MapLibre (same metres per pixel)', () => {
    const a = geoToPose({ lat: 52.52, lon: 13.4, zoom: 14, bearing: 0, pitch: 60 }, 600), b = geoToPose({ lat: 52.52, lon: 13.4, zoom: 14, bearing: 0, pitch: 60 }, 1200);
    expect(b.dist / a.dist).toBeCloseTo(2, 6);
  });
});

describe('cinematic paths', () => {
  const a = { x: 0, z: 0, dist: 2000, az: 350, tilt: 30 }, b = { x: 6000, z: -3000, dist: 900, az: 20, tilt: 25 };
  it('starts and lands exactly on the poses, and turns the short way', () => {
    const s0 = flightPose(a, b, 0); expect(s0.x).toBe(0); expect(s0.dist).toBeCloseTo(2000, 6); expect(s0.az).toBe(350);
    const end = flightPose(a, b, 1); expect(end.x).toBeCloseTo(b.x); expect(end.dist).toBeCloseTo(b.dist); expect(end.az).toBeCloseTo(380); expect(end.tilt).toBeCloseTo(b.tilt);
    expect(turn(350, 20)).toBe(30); expect(turn(20, 350)).toBe(-30); expect(ease(0.5)).toBeCloseTo(0.5);
  });
  it('rises over the city between far-apart stops', () => {
    expect(flightPose(a, b, 0.5).dist).toBeGreaterThan(Math.max(a.dist, b.dist));
  });
  it('plays a tour as one film: every stop flown to, then held', () => {
    const t = TOURS[0], shots = t.stops.map((s) => shotPose(s, H)), f = planFilm(a, shots, 10, 2);
    expect(f.segs).toHaveLength(shots.length * 2);
    const mid = filmAt(f, f.segs[1].t0 + 5); expect(mid.kind).toBe('hold'); expect(mid.stop).toBe(0); expect(mid.pose.az).toBeCloseTo(shots[0].az + 10);
    const last = filmAt(f, f.T + 1); expect(last.done).toBe(true); expect(last.stop).toBe(shots.length - 1);
    // continuous: no jump between the end of a hold and the start of the next flight
    const s = f.segs[2], before = filmAt(f, s.t0 - 1e-6).pose, after = filmAt(f, s.t0 + 1e-6).pose;
    expect(Math.abs(before.x - after.x)).toBeLessThan(0.5); expect(Math.abs(before.az - after.az)).toBeLessThan(0.1);
    expect(readSeconds('')).toBe(9); expect(readSeconds('word '.repeat(500))).toBe(24);
  });
  it('puts the eye at the viewpoint for "Look from here"', () => {
    const v = { lon: 13.4094, lat: 52.5208, eyeM: 203, look: 250 }, p = lookFromPose(v), e = eyeOf(p);
    expect(e.x).toBeCloseTo(toX(v.lon), 3); expect(e.z).toBeCloseTo(toZ(v.lat), 3); expect(e.up).toBeCloseTo(203, 3); expect(p.az).toBe(250);
  });
});

describe('sunset', () => {
  it('sets in the southwest in December and the northwest in June', () => {
    const dec = nextSunset(Date.UTC(2026, 11, 14, 9), 52.52, 13.405)!, jun = nextSunset(Date.UTC(2026, 5, 21, 9), 52.52, 13.405)!;
    expect(compass16(dec.azimuth)).toMatch(/southwest/); expect(dec.azimuth).toBeGreaterThan(220); expect(dec.azimuth).toBeLessThan(235);
    expect(jun.azimuth).toBeGreaterThan(300); expect(new Date(dec.t).getUTCHours()).toBe(14);
  });
});
