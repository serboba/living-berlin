// Traffic layer: Berlin local time, the time-of-day density curve and the flow model
// (web/src/layers/feeds/_traffic-sim.ts), the path codec / matching index (shared/traffic.ts) and the VIZ connector's
// parsing (server/src/feeds/viz-traffic.ts). Fixtures are copied from real responses (Dec 2026).
import { describe, expect, it } from 'vitest';
import { berlinClock, carsPerKm, DAY_PEAK_HOURS, densityAt, flowCarsPerKm, flowPerHour, JAM_PER_LANE_KM, speedMs } from '../web/src/layers/feeds/_traffic-sim.ts';
import { PolyIndex, decodePath, encodePath, midOf } from '../shared/traffic.ts';
import { alignLive, buildNet, parseLosCsv } from '../server/src/feeds/viz-traffic.ts';

const at = (iso: string) => Date.parse(iso);

describe('berlinClock', () => {
  it('uses Europe/Berlin local time (CET in winter, CEST in summer)', () => {
    expect(berlinClock(at('2026-12-14T07:00:00Z'))).toEqual({ hour: 8, weekday: 1 }); // Mon 08:00 CET
    expect(berlinClock(at('2026-07-15T06:30:00Z'))).toEqual({ hour: 8.5, weekday: 3 }); // Wed 08:30 CEST
    expect(berlinClock(at('2026-12-12T23:30:00Z')).weekday).toBe(0); // Sat 23:30 UTC = Sun 00:30 Berlin
  });
});

describe('densityAt', () => {
  it('peaks in the weekday rush hours', () => {
    const am = densityAt(at('2026-12-14T07:00:00Z')); // Mon 08:00
    const pm = densityAt(at('2026-12-14T16:00:00Z')); // Mon 17:00
    expect(am.value).toBeCloseTo(1, 5);
    expect(pm.value).toBeCloseTo(1, 5);
    expect(am.level).toBe('rush hour');
    expect(am.phrase).toBe('busy (rush hour)');
  });
  it('is near empty in the small hours', () => {
    const d = densityAt(at('2026-12-15T02:00:00Z')); // Tue 03:00
    expect(d.value).toBeLessThan(0.06);
    expect(d.level).toBe('quiet night');
  });
  it('is moderate at midday and lower on weekends', () => {
    const mid = densityAt(at('2026-12-14T11:00:00Z')); // Mon 12:00
    expect(mid.value).toBeGreaterThan(0.5);
    expect(mid.value).toBeLessThan(0.75);
    const sat = densityAt(at('2026-12-12T07:00:00Z')); // Sat 08:00
    const sun = densityAt(at('2026-12-13T07:00:00Z')); // Sun 08:00
    expect(sat.weekend).toBe(true);
    expect(sat.value).toBeLessThan(0.3);
    expect(sun.value).toBeLessThan(sat.value);
    expect(sat.level).not.toBe('rush hour');
  });
  it('is quiet late on Sunday evening (work day ahead), livelier late on Saturday', () => {
    const sun = densityAt(at('2026-12-13T22:45:00Z')); // Sun 23:45
    const sat = densityAt(at('2026-12-12T22:45:00Z')); // Sat 23:45
    expect(sun.level).toBe('quiet night');
    expect(sat.value).toBeGreaterThan(sun.value);
  });
  it('rises monotonically through the morning ramp', () => {
    let prev = -1;
    for (let h = 4; h <= 7.5; h += 0.25) {
      const v = densityAt(at('2026-12-14T00:00:00Z') + (h - 1) * 3600_000).value; // Mon, Berlin = UTC+1
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe('road class profiles', () => {
  it('main roads carry more cars, motorways keep some traffic at night', () => {
    expect(carsPerKm('primary', 1)).toBeGreaterThan(carsPerKm('secondary', 1));
    expect(carsPerKm('secondary', 1)).toBeGreaterThan(carsPerKm('tertiary', 1));
    expect(carsPerKm('motorway', 0.02)).toBeGreaterThan(carsPerKm('primary', 0.02));
  });
  it('slows city traffic in the rush hour', () => {
    expect(speedMs('primary', 0) * 3.6).toBeCloseTo(48, 5);
    expect(speedMs('primary', 1)).toBeLessThan(speedMs('primary', 0) * 0.6);
    expect(speedMs('motorway', 1)).toBeGreaterThan(speedMs('primary', 1));
  });
});

describe('flow model (DTVw × time of day / speed)', () => {
  it('a weekday adds up to the DTVw', () => {
    // 24 h at the weekday curve, both directions, equals the daily volume
    let sum = 0;
    for (let m = 0; m < 24 * 60; m += 5) sum += flowPerHour(30_000, densityAt(at('2026-12-13T23:00:00Z') + m * 60_000).value) * 2 * (5 / 60);
    expect(sum).toBeGreaterThan(30_000 * 0.97);
    expect(sum).toBeLessThan(30_000 * 1.03);
    expect(DAY_PEAK_HOURS).toBeGreaterThan(10);
    expect(DAY_PEAK_HOURS).toBeLessThan(18);
  });
  it('density = flow / speed, more cars when slow, capped at jam density', () => {
    const free = flowCarsPerKm(30_000, 1, 50, 2);
    const slow = flowCarsPerKm(30_000, 1, 15, 2);
    expect(slow).toBeGreaterThan(free * 3);
    expect(free).toBeGreaterThan(15); // a busy main road at peak: tens of cars per km and direction
    expect(free).toBeLessThan(40);
    expect(flowCarsPerKm(200_000, 1, 1, 2)).toBe(2 * JAM_PER_LANE_KM);
    expect(flowCarsPerKm(30_000, densityAt(at('2026-12-15T02:00:00Z')).value, 50, 2)).toBeLessThan(2); // Tue 03:00
  });
});

describe('path codec and matching index', () => {
  const line = [[13.37029, 52.4671], [13.37021, 52.46612], [13.3702, 52.4655]];
  it('round-trips at ~1 m precision and drops duplicate points', () => {
    const enc = encodePath([...line, [13.370201, 52.465501]]);
    expect(enc.length).toBe(6);
    const dec = decodePath(enc);
    line.flat().forEach((v, i) => expect(dec[i]).toBeCloseTo(v, 5));
  });
  it('finds the nearest polyline running in the requested direction', () => {
    const north = decodePath(encodePath([[13.4, 52.5], [13.4, 52.502]])); // northbound
    const south = decodePath(encodePath([[13.40005, 52.502], [13.40005, 52.5]])); // southbound, 3.4 m east
    const idx = new PolyIndex([north, south]);
    expect(idx.nearest(13.40004, 52.501, 0, 1, 20, 0.7, true)?.i).toBe(0);
    expect(idx.nearest(13.40001, 52.501, 0, -1, 20, 0.7, true)?.i).toBe(1);
    expect(idx.nearest(13.4, 52.501, 1, 0, 20, 0.7, false)).toBeNull(); // crossing road: wrong heading
    expect(idx.nearest(13.401, 52.501, 0, 1, 20, 0.7, true)).toBeNull(); // 68 m away
    const m = midOf(north)!;
    expect(m.lat).toBeCloseTo(52.501, 5);
    expect(m.dy).toBeCloseTo(1, 5);
  });
});

describe('VIZ traffic connector', () => {
  // real feature shapes from mdh:vmzlos-step and verkehrsmengen_2023:dtvw2023kfz
  const los = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.370285, 52.467104], [13.37021, 52.466124]] }, properties: { gid: 2, strkat_1: 'II', freeflowspeed: 33 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.37021, 52.466124], [13.370285, 52.467104]] }, properties: { gid: 1, strkat_1: 'III', freeflowspeed: 40.47 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.5, 52.5], [13.501, 52.5]] }, properties: { gid: 3, strkat_1: 'IV', freeflowspeed: null } },
  ] };
  const dtv = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.37025, 52.4675], [13.37018, 52.4658]] }, properties: { str_name: 'Tempelhofer Damm', dtvw_kfz: 39100 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[13.5003, 52.4999], [13.5003, 52.5005]] }, properties: { str_name: 'Querstraße', dtvw_kfz: 5000 } },
  ] };
  const net = buildNet(los, dtv, 1000);
  it('builds the network sorted by gid, with names and volumes from parallel DTVw links only', () => {
    expect(net.segs.gid).toEqual([1, 2, 3]);
    expect(net.segs.cat).toEqual([3, 2, 4]);
    expect(net.segs.ff).toEqual([40, 33, 0]);
    expect(net.segs.name.map((n) => (n >= 0 ? net.names[n] : null))).toEqual(['Tempelhofer Damm', 'Tempelhofer Damm', null]);
    expect(net.segs.dtv).toEqual([39100, 39100, 0]); // the crossing street is not a match
    expect(net.linkCount).toBe(2);
  });
  it('parses the CSV and aligns it with the network', () => {
    const rows = parseLosCsv('FID,gid,closed,los,speedavg\nvmzlos-step.fid-1,1,0,3,40.47\nvmzlos-step.fid-2,2,0,1,13.3\nvmzlos-step.fid-3,3,1,7,0\nvmzlos-step.fid-4,99,0,3,50\n');
    expect(rows[1]).toEqual({ gid: 2, los: 1, v: 13.3, closed: false });
    const a = alignLive(net, rows, 5000, null);
    expect(a.live.los).toBe('317');
    expect(a.live.v).toEqual([40, 13, 0]);
    expect(a.live.counts).toMatchObject({ free: 1, slow: 1, closed: 1, none: 0 });
    expect(a.unknown).toBe(1);
    expect(a.live.changedAt).toBe(5000);
    // unchanged values keep the old change time; a change moves it
    expect(alignLive(net, rows, 9000, a.live).live.changedAt).toBe(5000);
    expect(alignLive(net, rows.map((r) => (r.gid === 2 ? { ...r, los: 0 } : r)), 9000, a.live).live.changedAt).toBe(9000);
  });
  it('rejects an unexpected CSV header', () => {
    expect(() => parseLosCsv('a,b,c\n1,2,3')).toThrow(/header/);
  });
});
