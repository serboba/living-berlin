import { describe, expect, it } from 'vitest';
import { TransitEngine, serviceDayBase } from '../shared/transit-engine.ts';
import { LiveMatcher, parseRadar, tiles, type LiveWire, type LiveRow } from '../shared/realtime-positions.ts';
import { BERLIN } from '../shared/geo.ts';
import type { TransitIndex } from '../shared/transit.ts';

// Two M1 trams 10 min apart on a straight 1 km line A–B–C, plus a bus 'M1'-named decoy of another mode.
function index(): TransitIndex {
  return {
    version: 1, generated: 'test', source: 'test', feedStart: '20261210', days: 8,
    routes: [{ id: 'r', name: 'M1', type: 900, mode: 'tram', color: '#d6336c' }, { id: 'b', name: 'M1', type: 700, mode: 'bus', color: '#8e44ad' }],
    stops: [
      { name: 'A', lon: 13.40, lat: 52.52 },
      { name: 'B', lon: 13.4074, lat: 52.52 },
      { name: 'C', lon: 13.4148, lat: 52.52 },
    ],
    shapes: [{ c: [1340000, 5252000, 1341480, 5252000], d: [0, 1003] }],
    patterns: [{ r: 0, s: 0, h: 'C', st: [0, 1, 2], d: [0, 501, 1003] }, { r: 1, s: 0, h: 'C', st: [0, 1, 2], d: [0, 501, 1003] }],
    profiles: [[0, 0, 120, 180, 300, 300]], // dep A 0 s, B arr 120 dep 180, C arr 300
    services: [Buffer.from([0xff]).toString('base64')],
    trips: { id: ['t1', 't2', 'bus'], p: [0, 0, 1], f: [0, 0, 0], v: [0, 0, 0], t0: [12 * 3600, 12 * 3600 + 600, 12 * 3600] },
  };
}

const DAY = '20261213';
const base = serviceDayBase(DAY);
const iso = (s: number) => new Date(s * 1000).toISOString();

function movement(id: string, lon: number, lat: number, t1Start: number, extra: Record<string, unknown> = {}) {
  const stop = (sid: string, lo: number, la: number) => ({ type: 'stop', id: sid, name: sid, location: { type: 'location', latitude: la, longitude: lo } });
  return {
    tripId: id, direction: 'C',
    line: { type: 'line', name: 'M1', product: 'tram', mode: 'train' },
    location: { type: 'location', latitude: lat, longitude: lon },
    nextStopovers: [
      { stop: stop('A', 13.40, 52.52), plannedDeparture: iso(t1Start), departure: iso(t1Start), plannedArrival: null },
      { stop: stop('B', 13.4074, 52.52), plannedArrival: iso(t1Start + 120), arrivalDelay: 60, plannedDeparture: iso(t1Start + 180) },
      { stop: stop('C', 13.4148, 52.52), plannedArrival: iso(t1Start + 300), arrivalDelay: 60, plannedDeparture: null, ...extra },
    ],
    frames: [],
  };
}

describe('radar parsing', () => {
  it('turns movements into compact rows with stop hints', () => {
    const rows = parseRadar([movement('h1', 13.403, 52.52, base + 43200), { tripId: 'x', line: { product: 'zeppelin', name: 'Z' }, location: { latitude: 1, longitude: 2 } }]);
    expect(rows).toHaveLength(1);
    const [id, line, mode, lon, lat, canc, delay, hints] = rows[0];
    expect([id, line, mode, lon, lat, canc, delay]).toEqual(['h1', 'M1', 'tram', 13.403, 52.52, 0, 60]);
    expect(hints).toHaveLength(3);
    expect(hints[0]).toEqual([13.4, 52.52, base + 43200]);
  });
  it('flags a trip whose remaining stops are all cancelled', () => {
    const m = movement('h1', 13.403, 52.52, base + 43200);
    for (const s of m.nextStopovers.slice(1)) Object.assign(s, { cancelled: true });
    expect(parseRadar([m])[0][5]).toBe(1);
  });
  it('tiles the Berlin bbox without gaps', () => {
    const t = tiles(BERLIN.bounds, 2);
    expect(t).toHaveLength(4);
    expect(Math.min(...t.map((x) => x[1]))).toBeCloseTo(13.08);
    expect(Math.max(...t.map((x) => x[0]))).toBeCloseTo(52.68);
  });
});

describe('live matching', () => {
  const eng = new TransitEngine(index());
  const start1 = base + 12 * 3600, start2 = start1 + 600;
  const wire = (t: number, rows: LiveRow[]): LiveWire => ({ t, rtAt: null, calls: 1, v: rows });

  it('matches by line, mode and planned times, and computes the offset vs the timetable', () => {
    const m = new LiveMatcher(eng);
    // at 60 s the timetable puts t1 at 250 m; the live point is at ~150 m (running late)
    const rows = parseRadar([movement('h1', 13.4022, 52.52, start1), movement('h2', 13.40, 52.52, start2)]);
    m.match(wire(start1 + 60, rows), null);
    expect(m.stats.matched).toBe(2); // h2 waits at A: matched to t2 with no offset
    expect(m.fixes.get(`t2|${DAY}`)!.offset).toBe(0);
    const f = m.fixes.get(`t1|${DAY}`)!;
    expect(f).toBeTruthy();
    expect(f.dist).toBeGreaterThan(140);
    expect(f.dist).toBeLessThan(160);
    expect(f.offset).toBeCloseTo(f.dist - 250.5, 0);
    expect(f.off).toBeLessThan(1);
  });

  it('applies the offset in the engine, blending it in and dead-reckoning between fixes', () => {
    const m = new LiveMatcher(eng);
    m.match(wire(start1 + 60, parseRadar([movement('h1', 13.4022, 52.52, start1)])), null);
    const key = `t1|${DAY}`;
    const target = m.fixes.get(key)!.offset;
    const o1 = m.offsets(start1 + 60).get(key)!;
    expect(Math.abs(o1)).toBeGreaterThan(0);
    expect(Math.abs(o1)).toBeLessThanOrEqual(Math.abs(target));
    let o = o1;
    for (let s = 65; s < 90; s += 5) o = m.offsets(start1 + s).get(key)!;
    expect(o).toBeCloseTo(target, 0);
    const est = eng.snapshot((start1 + 90) * 1000, null).vehicles[0];
    const liveV = eng.snapshot((start1 + 90) * 1000, null, 6, false, { offsets: new Map([[key, o]]) }).vehicles[0];
    expect(liveV[1]).toBeLessThan(est[1]); // behind the estimate (further west)
    expect(liveV[3]).toBeGreaterThan(liveV[1]); // still moving east at timetable pace
    expect(m.liveKeys(start1 + 90).has(key)).toBe(true);
    // a fix older than 90 s no longer counts, and the offset fades out
    expect(m.liveKeys(start1 + 200).has(key)).toBe(false);
    let late = 1e9;
    for (let s = 155; s < 260; s += 5) late = m.offsets(start1 + s).get(key) ?? 0;
    expect(late).toBe(0);
  });

  it('does not match another mode with the same line name, or wrong times', () => {
    const m = new LiveMatcher(eng);
    const bus = parseRadar([movement('hb', 13.4022, 52.52, start1)]).map((r) => { r[2] = 'ubahn'; return r; });
    const off = parseRadar([movement('ht', 13.4022, 52.52, start1 + 300)]);
    m.match(wire(start1 + 60, [...bus, ...off]), null);
    expect(m.stats.matched).toBe(0);
    expect(m.stats.noCandidate).toBe(1);
    expect(m.stats.noMatch).toBe(1);
  });

  it('hides trips HAFAS reports as cancelled', () => {
    const m = new LiveMatcher(eng);
    const mv = movement('h1', 13.4022, 52.52, start1);
    for (const s of mv.nextStopovers.slice(1)) Object.assign(s, { cancelled: true });
    m.match(wire(start1 + 60, parseRadar([mv])), null);
    expect(m.cancelled.has(`t1|${DAY}`)).toBe(true);
    const snap = eng.snapshot((start1 + 60) * 1000, null, 6, false, { hide: m.cancelled });
    expect(snap.vehicles.map((v) => v[7])).not.toContain(`t1|${DAY}`);
  });
});
