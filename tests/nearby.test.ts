// "Near me" helpers: where to look, which stations, which departures.
import { describe, expect, it } from 'vitest';
import { chooseOrigin, fmtDist, nextDepartures, pickStations } from '../web/src/ui/nearby-pick.ts';
import type { Departure, StationHit } from '../shared/transit-search.ts';

const centre = { lon: 13.405, lat: 52.52 };
const st = (id: number, dist: number, modes: StationHit['modes']): StationHit => ({ kind: 'station', id, name: `S${id}`, lon: 13.4, lat: 52.5, modes, lines: [], dist });
const dep = (t: number, extra: Partial<Departure> = {}): Departure => ({ key: `k${t}`, line: { key: 'bus:100', name: '100', mode: 'bus', color: '#a0f' }, headsign: 'Zoo', t, p: null, delay: null, canceled: false, running: false, ...extra });

describe('near me: origin', () => {
  it('uses the device position inside Berlin', () => {
    const o = chooseOrigin({ lon: 13.45, lat: 52.5, accuracy: 25 }, null, centre);
    expect(o).toMatchObject({ mode: 'you', lon: 13.45, lat: 52.5, accuracy: 25, note: null });
  });
  it('falls back to the map centre, saying why', () => {
    const out = chooseOrigin({ lon: 2.35, lat: 48.85 }, null, centre);
    expect(out).toMatchObject({ mode: 'centre', lon: 13.405, lat: 52.52 });
    expect(out.note).toMatch(/outside Berlin/);
    expect(chooseOrigin(null, 'denied', centre).note).toMatch(/Location access is off/);
    expect(chooseOrigin(null, 'timeout', centre).note).toMatch(/isn’t available/);
    expect(chooseOrigin(null, null, centre).note).toBeNull();
  });
});

describe('near me: stations and departures', () => {
  it('keeps the nearest three, swapping in a rail station if none has one', () => {
    expect(pickStations([st(1, 90, ['bus']), st(2, 150, ['tram']), st(3, 200, ['bus']), st(4, 600, ['ubahn'])]).map((s) => s.id)).toEqual([1, 2, 4]);
    expect(pickStations([st(1, 90, ['bus']), st(2, 150, ['sbahn', 'bus']), st(3, 200, ['bus']), st(4, 600, ['ubahn'])]).map((s) => s.id)).toEqual([1, 2, 3]);
    expect(pickStations([st(3, 200, ['bus']), st(1, 90, ['bus'])], 2).map((s) => s.id)).toEqual([1, 3]);
  });
  it('lists the next departures by predicted time, skipping cancelled and departed ones', () => {
    const now = 1_000_000;
    const list = nextDepartures([dep(now - 120), dep(now + 300), dep(now + 60, { p: now + 400, delay: 340 }), dep(now + 100, { canceled: true }), dep(now + 200), dep(now + 900)], now, 3);
    expect(list.map((d) => d.t)).toEqual([now + 200, now + 300, now + 60]);
  });
  it('formats walking distance', () => {
    expect(fmtDist(84)).toBe('80 m · 1 min');
    expect(fmtDist(1234)).toBe('1.2 km · 15 min');
  });
});
