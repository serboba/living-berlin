import { describe, expect, it } from 'vitest';
import { parseCameraHash } from '../web/src/ui/permalink.ts';

describe('camera hash', () => {
  it('reads #lat,lon,zoom,bearing,pitch', () => {
    expect(parseCameraHash('#52.5163,13.3777,16.4,84,68')).toEqual({ center: [13.3777, 52.5163], zoom: 16.4, bearing: 84, pitch: 68 });
  });
  it('fills in missing bearing and pitch and clamps', () => {
    expect(parseCameraHash('#52.52,13.405,30')).toEqual({ center: [13.405, 52.52], zoom: 20, bearing: 0, pitch: 60 });
    expect(parseCameraHash('#52.52,13.405,12,190,95')).toMatchObject({ bearing: -170, pitch: 80 });
  });
  it("reads MapLibre's legacy #zoom/lat/lon/bearing/pitch", () => {
    expect(parseCameraHash('#13.5/52.52/13.405/-17/60')).toEqual({ center: [13.405, 52.52], zoom: 13.5, bearing: -17, pitch: 60 });
  });
  it('ignores other hashes and places outside Berlin', () => {
    for (const h of ['', '#', '#about', '#40.7,-74,12', '#a,b,c', '#52.52']) expect(parseCameraHash(h)).toBeNull();
  });
});
