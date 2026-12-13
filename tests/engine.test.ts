import { describe, expect, it } from 'vitest';
import { TransitEngine, serviceDayBase, berlinYmd } from '../server/src/transit/engine.ts';
import type { TransitIndex } from '../shared/transit.ts';

describe('service day', () => {
  it('is local midnight on a normal day', () => {
    // 2026-12-13 00:00 CET = 2026-12-12T23:00Z
    expect(serviceDayBase('20261213')).toBe(Date.UTC(2026, 11, 12, 23) / 1000);
  });
  it('is noon minus 12 h on a DST change day', () => {
    // 2027-03-28: clocks go forward at 02:00. Noon CEST = 10:00Z, minus 12 h = 2027-03-27T22:00Z.
    expect(serviceDayBase('20270328')).toBe(Date.UTC(2027, 2, 27, 22) / 1000);
  });
  it('formats Berlin dates', () => {
    expect(berlinYmd(Date.UTC(2026, 11, 12, 23, 30))).toBe('20261213');
  });
});

// One tram trip along a straight 1 km east–west line with three stops, running every day from the feed start.
function tinyIndex(): TransitIndex {
  return {
    version: 1, generated: 'test', source: 'test', feedStart: '20261210', days: 8,
    routes: [{ id: 'r', name: 'M1', type: 900, mode: 'tram', color: '#d6336c' }],
    stops: [
      { name: 'A', lon: 13.40, lat: 52.52 },
      { name: 'B', lon: 13.4074, lat: 52.52 },
      { name: 'C', lon: 13.4148, lat: 52.52 },
    ],
    shapes: [{ c: [1340000, 5252000, 1341480, 5252000], d: [0, 1003] }],
    patterns: [{ r: 0, s: 0, h: 'C', st: [0, 1, 2], d: [0, 501, 1003] }],
    profiles: [[0, 0, 120, 180, 300, 300]], // dep A 0 s, B arr 120 dep 180, C arr 300
    services: [Buffer.from([0xff]).toString('base64')],
    trips: { id: ['t1'], p: [0], f: [0], v: [0], t0: [12 * 3600] }, // departs 12:00
  };
}

describe('position estimation', () => {
  const eng = new TransitEngine(tinyIndex());
  const base = serviceDayBase('20261213');
  const at = (s: number) => eng.snapshot((base + 12 * 3600 + s) * 1000, null, 6).vehicles;

  it('interpolates between stops', () => {
    const v = at(60);
    expect(v).toHaveLength(1);
    expect(v[0][1]).toBeCloseTo(13.4037, 3); // halfway between A and B
    expect(v[0][5]).toBe(90); // heading east
    expect(v[0][6]).toBeNull(); // no realtime → no delay
  });
  it('dwells at a stop', () => {
    expect(at(150)[0][1]).toBeCloseTo(13.4074, 3);
  });
  it('is not shown before departure or after arrival', () => {
    expect(at(-30)).toHaveLength(0);
    expect(at(400)).toHaveLength(0);
  });
  it('applies and propagates realtime delay', () => {
    const t0 = base + 12 * 3600;
    const rt = { feedTime: 0, trips: new Map([['t1|20261213', { canceled: false, stops: [[0, null, t0 + 120] as [number, number | null, number | null]] }]]) };
    // 2 min late from A: at +60 s it has not left yet
    expect(eng.snapshot((t0 + 60) * 1000, rt).vehicles).toHaveLength(0);
    const v = eng.snapshot((t0 + 180) * 1000, rt).vehicles;
    expect(v[0][1]).toBeCloseTo(13.4037, 3);
    expect(v[0][6]).toBe(120);
  });
  it('skips canceled trips', () => {
    const rt = { feedTime: 0, trips: new Map([['t1|20261213', { canceled: true, stops: [] }]]) };
    expect(eng.snapshot((base + 12 * 3600 + 60) * 1000, rt).vehicles).toHaveLength(0);
  });
});
