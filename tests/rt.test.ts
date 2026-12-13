import { describe, expect, it } from 'vitest';
import { decodeRt, decodeTrip, encodeRtWindow, encodeTrip, RT_AHEAD_S, RT_BEHIND_S, type RTData } from '../shared/rt.ts';
import { render } from '../tools/gen-feed-registry.ts';
import fs from 'node:fs';

const now = 1_800_000_000;
const rt: RTData = {
  feedTime: now - 20,
  trips: new Map([
    // running now: stops every 2 min from 30 min ago to 40 min ahead
    ['a|20270115', { canceled: false, stops: Array.from({ length: 36 }, (_, i) => [i + 1, now - 1800 + i * 120, now - 1800 + i * 120 + 30] as [number, number, number]) }],
    // finished an hour ago
    ['b|20270115', { canceled: false, stops: [[1, now - 4000, now - 3990], [2, now - 3600, null]] }],
    // starts in two hours
    ['c|20270115', { canceled: false, stops: [[1, now + 7200, now + 7210]] }],
    // canceled, no stop updates
    ['d|20270115', { canceled: true, stops: [] }],
    // missing arrival times
    ['e|20270115', { canceled: false, stops: [[3, null, now - 60], [4, now + 60, null], [5, now + 200, now + 230]] }],
  ]),
};

describe('GTFS-RT wire format', () => {
  const w = decodeRt(JSON.parse(JSON.stringify(encodeRtWindow(rt, now))));

  it('keeps only trips near now, plus cancellations', () => {
    expect([...w.trips.keys()].sort()).toEqual(['a|20270115', 'd|20270115', 'e|20270115']);
    expect(w.trips.get('d|20270115')!.canceled).toBe(true);
  });

  it('keeps the window plus the stop before it, with exact times', () => {
    const a = w.trips.get('a|20270115')!.stops;
    const orig = rt.trips.get('a|20270115')!.stops;
    expect(a[0][2]!).toBeLessThan(now - RT_BEHIND_S);
    expect(a[1][2]!).toBeGreaterThanOrEqual(now - RT_BEHIND_S);
    expect(a.at(-1)![1]!).toBeLessThanOrEqual(now + RT_AHEAD_S);
    for (const s of a) expect(orig.find((o) => o[0] === s[0])).toEqual(s);
    expect(w.trips.get('e|20270115')!.stops).toEqual(rt.trips.get('e|20270115')!.stops);
  });

  it('round-trips a full trip', () => {
    const t = encodeTrip(rt, 'a|20270115')!;
    expect(decodeTrip(JSON.parse(JSON.stringify(t)))).toEqual(rt.trips.get('a|20270115'));
    expect(encodeTrip(rt, 'zzz')).toBeNull();
  });
});

describe('feed registry', () => {
  it('lists every plug-in feed (run npm run gen after adding one)', () => {
    expect(fs.readFileSync('server/src/feeds/_registry.ts', 'utf8')).toBe(render());
  });
});
