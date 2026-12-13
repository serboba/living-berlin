import { describe, expect, it } from 'vitest';
import { buildLines, simplify } from '../server/src/transit/lines.ts';
import { TransitEngine, serviceDayBase } from '../server/src/transit/engine.ts';
import { lineColor, lineKey, LINE_COLORS, TRAM_COLOR, BUS_COLOR, type TransitIndex } from '../shared/transit.ts';

describe('line colours', () => {
  it('uses the official U-/S-Bahn colours', () => {
    expect(lineColor('U2', 'ubahn', '#DA421E')).toBe(LINE_COLORS.U2);
    expect(lineColor('S41', 'sbahn', '#AD5937')).toBe('#A23B1E');
    expect(lineColor('S8', 'sbahn', '#2f9e44')).toBe('#4BB74A');
  });
  it('keeps bus replacement services named like U-Bahn lines purple', () => {
    expect(lineColor('U2', 'bus', '#8e44ad')).toBe(BUS_COLOR);
  });
  it('colours Berlin trams red and keeps real GTFS colours of other trams', () => {
    expect(lineColor('M10', 'tram', '#d6336c')).toBe(TRAM_COLOR); // index default colour → BVG red
    expect(lineColor('96', 'tram', '#009686')).toBe('#009686');
  });
  it('builds line keys', () => expect(lineKey('ubahn', 'U2')).toBe('ubahn:U2'));
});

describe('simplify', () => {
  it('drops collinear points and keeps corners', () => {
    const xs = Float64Array.from([0, 10, 20, 30, 30, 30]);
    const ys = Float64Array.from([0, 0, 0, 0, 10, 20]);
    expect(simplify(xs, ys, 1)).toEqual([0, 3, 5]);
  });
});

// Two directions of one tram line on the same street plus a branch, and an unrelated bus.
function index(): TransitIndex {
  const line = (lon0: number, lon1: number, lat: number) => [Math.round(lon0 * 1e5), Math.round(lat * 1e5), Math.round(lon1 * 1e5), Math.round(lat * 1e5)];
  return {
    version: 1, generated: 'test', source: 'test', feedStart: '20261210', days: 8,
    routes: [
      { id: 'r1', name: 'M10', type: 900, mode: 'tram', color: '#d6336c' },
      { id: 'r2', name: '100', type: 700, mode: 'bus', color: '#8e44ad' },
    ],
    stops: [{ name: 'A (Berlin)', lon: 13.40, lat: 52.52 }, { name: 'B (Berlin)', lon: 13.42, lat: 52.52 }],
    shapes: [
      { c: line(13.40, 13.42, 52.52), d: [0, 1357] }, // eastbound
      { c: line(13.42, 13.40, 52.52001), d: [0, 1357] }, // westbound, 1 m north: same street
      { c: [...line(13.40, 13.42, 52.52), 1342000, 5254000], d: [0, 1357, 3580] }, // branch north at the end
      { c: line(13.40, 13.42, 52.53), d: [0, 1357] }, // bus
    ],
    patterns: [
      { r: 0, s: 0, h: 'B', st: [0, 1], d: [0, 1357] },
      { r: 0, s: 1, h: 'A', st: [1, 0], d: [0, 1357] },
      { r: 0, s: 2, h: 'North', st: [0, 1], d: [0, 1357] },
      { r: 1, s: 3, h: 'B', st: [0, 1], d: [0, 1357] },
    ],
    profiles: [[0, 0, 300, 300]],
    services: [Buffer.from([0xff]).toString('base64')],
    trips: { id: ['t1', 't2', 't3', 't4', 't5'], p: [0, 0, 1, 2, 3], f: [0, 0, 0, 0, 0], v: [0, 0, 0, 0, 0], t0: [43200, 44000, 43200, 43200, 43200] },
  };
}

describe('buildLines', () => {
  it('draws each track once per line and adds uncovered branches', () => {
    const lines = buildLines(index(), { modes: ['tram'] });
    expect(lines).toHaveLength(1);
    const l = lines[0];
    expect(l.line).toBe('tram:M10');
    expect(l.color).toBe(TRAM_COLOR);
    // the busiest shape, then only the northern branch of shape 2 (the westbound direction is covered)
    expect(l.paths).toHaveLength(2);
    expect(l.paths[0]).toEqual([13.4, 52.52, 13.42, 52.52]);
    expect(l.paths[1].slice(-2)).toEqual([13.42, 52.54]);
  });
  it('filters by mode', () => {
    expect(buildLines(index(), { modes: ['bus'] }).map((l) => l.line)).toEqual(['bus:100']);
  });
});

describe('trip detail', () => {
  const eng = new TransitEngine(index());
  const base = serviceDayBase('20261213');
  it('lists stops with scheduled and predicted times', () => {
    const t0 = base + 43200;
    const rt = { feedTime: 0, trips: new Map([['t1|20261213', { canceled: false, stops: [[0, null, t0 + 60], [1, t0 + 420, null]] as [number, number | null, number | null][] }]]) };
    const d = eng.tripDetail('t1|20261213', rt, (t0 + 120) * 1000)!;
    expect(d.route).toBe('M10');
    expect(d.line).toBe('tram:M10');
    expect(d.headsign).toBe('B');
    expect(d.realtime).toBe(true);
    expect(d.next).toBe(1);
    expect(d.delay).toBe(120);
    expect(d.stops[0]).toMatchObject({ name: 'A (Berlin)', t: t0, p: t0 + 60 });
    expect(d.stops[1]).toMatchObject({ t: t0 + 300, p: t0 + 420 });
  });
  it('works without realtime and for unknown trips', () => {
    const d = eng.tripDetail('t2|20261213', null, (base + 44000) * 1000)!;
    expect(d.realtime).toBe(false);
    expect(d.delay).toBeNull();
    expect(d.stops.every((s) => s.p === null)).toBe(true);
    expect(eng.tripDetail('nope|20261213', null)).toBeNull();
  });
});
