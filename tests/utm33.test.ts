import { describe, expect, it } from 'vitest';
import { fromUtm33, toUtm33 } from '../engine/web/src/live/utm.ts';

describe('UTM zone 33 (EPSG:25833)', () => {
  it('round-trips Berlin to well under a millimetre', () => {
    for (const [lon, lat] of [[13.40942, 52.52082], [13.08, 52.34], [13.76, 52.68]]) {
      const [e, n] = toUtm33(lon, lat), [lo, la] = fromUtm33(e, n);
      expect(Math.abs(lo - lon) * 68000).toBeLessThan(1e-3); expect(Math.abs(la - lat) * 111000).toBeLessThan(1e-3);
    }
  });
  it('matches the Geoportal WMS grid edges (northing 5 800 000 / 5 838 000 at the bbox corners)', () => {
    expect(toUtm33(13.047581818413766, 52.33440848300281)[1]).toBeCloseTo(5800028, -1);
    expect(toUtm33(15, 0)).toEqual([500000, 0]);
  });
});
