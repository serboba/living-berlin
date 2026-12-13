// Simulated traffic: Berlin local time and the time-of-day density curve (web/src/layers/feeds/_traffic-sim.ts).
import { describe, expect, it } from 'vitest';
import { berlinClock, carsPerKm, densityAt, speedMs } from '../web/src/layers/feeds/_traffic-sim.ts';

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
