// Engine feed helpers (engine/web/src/berlin/feeds): radar resampling, vehicle clustering, satellite passes.
import { describe, expect, it } from 'vitest';
import { inverse, renderRGBA, sampler } from '../engine/web/src/berlin/feeds/radar.ts';
import { clusterPoints } from '../engine/web/src/berlin/feeds/cluster.ts';
import { passes, satrecOf, sunAltitude } from '../engine/web/src/berlin/feeds/orbits.ts';

// Bright Sky's grid around Mitte (NW, NE, SE, SW), as served by /api/radar
const CORNERS: [number, number][] = [[12.5951, 53.07215], [14.33135, 53.00882], [14.20396, 51.96668], [12.5186, 52.02779]];

describe('radar resampling', () => {
  it('inverts the corner mapping', () => {
    expect(inverse(CORNERS, 12.5951, 53.07215).map((x) => Math.abs(+x.toFixed(4)))).toEqual([0, 0]);
    expect(inverse(CORNERS, 14.20396, 51.96668).map((x) => Math.abs(+x.toFixed(4)))).toEqual([1, 1]);
    const [u, v] = inverse(CORNERS, 13.405, 52.52);
    expect(u).toBeGreaterThan(0.45); expect(u).toBeLessThan(0.55); expect(v).toBeGreaterThan(0.45); expect(v).toBeLessThan(0.55);
  });
  it('puts a wet cell where it is, north up', () => {
    const w = 121, h = 121, bytes = new Uint8Array(w * h);
    // a 5×5 block of heavy rain in the grid's north-west quarter
    for (let y = 20; y < 25; y++) for (let x = 20; x < 25; x++) bytes[y * w + x] = 200;
    const sm = sampler({ corners: CORNERS, width: w, height: h }, 128), { rgba, maxMmH } = renderRGBA(bytes, { width: w, height: h }, sm);
    expect(sm.W).toBeGreaterThan(100); expect(sm.H).toBeGreaterThan(100);
    expect(maxMmH).toBeGreaterThan(5);
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < sm.H; y++) for (let x = 0; x < sm.W; x++) if (rgba[(y * sm.W + x) * 4 + 3] > 0) { sx += x; sy += y; n++; }
    expect(n).toBeGreaterThan(0);
    expect(sx / n / sm.W).toBeLessThan(0.3); // west
    expect(sy / n / sm.H).toBeLessThan(0.3); // north (image row 0 is north)
  });
});

describe('clusters', () => {
  it('groups nearby points into one stable cell', () => {
    const c = clusterPoints<[number, number]>([[13.4, 52.52], [13.4002, 52.5201], [13.5, 52.5]], (p) => p, 250);
    expect(c.length).toBe(2);
    expect(c.find((x) => x.items.length === 2)!.key).toBe(clusterPoints<[number, number]>([[13.4001, 52.52005]], (p) => p, 250)[0].key);
  });
});

describe('satellite passes', () => {
  it('finds ISS passes over Berlin', () => {
    const iss = satrecOf('1 25544U 98067A   26347.51652240  .00005544  00000+0  10554-3 0  9992', '2 25544  51.6312 132.5563 0007130 125.1061 235.0597 15.49861727599556')!;
    expect(iss).not.toBeNull();
    const from = Date.parse('2026-12-13T12:00:00Z'), l = passes(iss, from, 24, 10);
    expect(l.length).toBeGreaterThan(1);
    for (const p of l) { expect(p.set).toBeGreaterThan(p.rise); expect(p.set - p.rise).toBeLessThan(15 * 60e3); expect(p.maxEl).toBeGreaterThanOrEqual(10); }
  });
  it('knows night from day', () => {
    expect(sunAltitude(Date.parse('2026-06-21T11:00:00Z'))).toBeGreaterThan(55);
    expect(sunAltitude(Date.parse('2026-12-14T23:00:00Z'))).toBeLessThan(-40);
  });
});
