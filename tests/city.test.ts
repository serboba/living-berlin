// City feeds: Berlin wall-clock helpers, OSM opening hours → intervals, the Christmas market free-text parser and the
// browser-side open-state lookup.
import { describe, expect, it } from 'vitest';
import { berlinToEpoch, berlinParts, hoursWindow, osmIntervals } from '../server/src/feeds/_city.ts';
import { marketDayHours, seasonDays } from '../server/src/feeds/_market-hours.ts';
import { foodCategory } from '../server/src/feeds/city-food.ts';
import { stateAt, todayText, statusText } from '../web/src/layers/feeds/_city.ts';

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fmt = (r: [number, number, number][] | undefined) => r?.map(([a, b, u]) => `${hhmm(a)}-${hhmm(b)}${u ? '?' : ''}`).join(',');

describe('Berlin time', () => {
  it('converts wall-clock time across DST', () => {
    expect(new Date(berlinToEpoch(2026, 12, 13, 19 * 60 + 30)).toISOString()).toBe('2026-12-13T18:30:00.000Z');
    expect(new Date(berlinToEpoch(2026, 7, 1, 12 * 60)).toISOString()).toBe('2026-07-01T10:00:00.000Z');
    const p = berlinParts(Date.parse('2026-03-29T01:30:00Z')); // after the spring-forward
    expect([p.h, p.mi]).toEqual([3, 30]);
  });
});

describe('OSM opening hours', () => {
  it('evaluates intervals in Berlin time for the window', () => {
    const now = Date.parse('2026-12-13T18:30:00Z'); // Sunday 19:30 in Berlin
    const w = hoursWindow(now);
    expect(w.day).toBe('2026-12-13');
    const [a, b, bad] = osmIntervals(['Mo-Sa 12:00-16:30, 18:00-22:00', 'Su 10:00-20:00', 'nonsense hours'], w);
    expect(bad).toBeNull();
    // Sunday closed, Monday 12:00-16:30 and 18:00-22:00 (minutes from Sunday midnight)
    expect(a!.slice(0, 6)).toEqual([1440 + 720, 1440 + 990, 0, 1440 + 1080, 1440 + 1320, 0]);
    expect(b!.slice(0, 3)).toEqual([600, 1200, 0]);
    const h = { ...w, iv: [a, b] };
    expect(stateAt(b, h, now).status).toBe('open');
    expect(statusText(stateAt(b, h, now), now)).toBe('Open · closes in 30 min');
    expect(stateAt(a, h, now)).toMatchObject({ status: 'closed', next: w.base + (1440 + 720) * 60_000 });
    expect(todayText(b, h, now)).toBe('10:00–20:00');
    expect(todayText(a, h, now)).toBe('closed today');
  });

  it('treats comment-only hours ("at events") as unknown, not open', () => {
    const now = Date.parse('2026-12-13T18:30:00Z');
    const w = hoursWindow(now);
    const [c, t] = osmIntervals(['"Nur nach Terminvereinbarung"', 'Tu-Su 18:00+'], w);
    const h = { ...w, iv: [c, t] };
    expect(stateAt(c, h, now).status).toBe('unknown');
    expect(todayText(c, h, now)).toBeNull();
    expect(stateAt(t, h, now)).toMatchObject({ status: 'open', approx: true });
  });

  it('classifies food places', () => {
    expect(foodCategory({ amenity: 'fast_food', cuisine: 'kebab;pizza' })).toBe('doner');
    expect(foodCategory({ amenity: 'pub' })).toBe('bar');
    expect(foodCategory({ shop: 'kiosk' })).toBe('spaeti');
    expect(foodCategory({ amenity: 'marketplace' })).toBeNull();
  });
});

describe('Christmas market hours (berlin.de free text)', () => {
  it('reads season lists', () => {
    expect(seasonDays('28.11.2026\n05.12.2026', '29.11.2026\n05.12.2026', 2026)).toEqual(['2026-11-28', '2026-11-29', '2026-12-05']);
    expect(seasonDays('am 29.11., \nam 06.12.,', '', 2026)).toEqual(['2026-11-29', '2026-12-06']);
    expect(seasonDays('18.11.2026', '03.01.2027', 2026)).toHaveLength(47);
  });

  it('handles weekday ranges, closures and holidays', () => {
    const days = seasonDays('23.11.2026', '03.01.2027', 2026);
    const h = marketDayHours('Mo-Fr 12-22 Uhr \nSa-So 11-22 Uhr \n03.01.2027 12-20 Uhr \nHeiligabend und Sylvester geschlossen', days, 2026);
    expect(fmt(h.get('2026-12-14'))).toBe('12:00-22:00'); // Monday
    expect(fmt(h.get('2026-12-13'))).toBe('11:00-22:00'); // Sunday
    expect(h.get('2026-12-24')).toEqual([]);
    expect(h.get('2026-12-31')).toEqual([]);
    expect(fmt(h.get('2027-01-03'))).toBe('12:00-20:00');
  });

  it('pairs times with the right days and carries day-only lines over', () => {
    const d = seasonDays('13.11.2026', '24.12.2026', 2026);
    const h = marketDayHours('Montag bis Samstag, \n11:00 Uhr bis 20:00 Uhr\nSonntags 12: 00 Uhr bis 19:00 Uhr\nHeiligabend 10:00 Uhr bis 14:00 Uhr', d, 2026);
    expect(fmt(h.get('2026-12-12'))).toBe('11:00-20:00');
    expect(fmt(h.get('2026-12-13'))).toBe('12:00-19:00');
    expect(fmt(h.get('2026-12-24'))).toBe('10:00-14:00');
    const h2 = marketDayHours('Mo.-Sa. 11-21 Uhr / So. 13-19 Uhr (24.-26.12. geschlossen)', seasonDays('23.11.2026', '30.12.2026', 2026), 2026);
    expect(fmt(h2.get('2026-12-13'))).toBe('13:00-19:00');
    expect(h2.get('2026-12-25')).toEqual([]);
    const h3 = marketDayHours('Samstags von 12-20 Uhr - Sonntags von 11-19 Uhr', ['2026-12-12', '2026-12-13'], 2026);
    expect(fmt(h3.get('2026-12-12'))).toBe('12:00-20:00');
    expect(fmt(h3.get('2026-12-13'))).toBe('11:00-19:00');
  });

  it('closes weekdays that no weekday rule names, flags open-ended hours', () => {
    const h = marketDayHours('Weihnachtsmarkt: Mi–Sa, 17:00 - 22:00 Uhr\nWeihnachtsdinner: Mi–Fr, 18:00 - 23:00 Uhr', ['2026-12-12', '2026-12-13'], 2026);
    expect(fmt(h.get('2026-12-12'))).toBe('17:00-22:00');
    expect(h.get('2026-12-13')).toEqual([]);
    const h2 = marketDayHours('Montag bis Freitag ab 15 Uhr\nSamstag & Sonntag ab 12 Uhr', ['2026-12-13'], 2026);
    expect(h2.get('2026-12-13')?.[0]?.[2]).toBe(1);
    const h3 = marketDayHours('25./26. Dezember: 11 bis 18 Uhr\n24. Dezember: geschlossen\ntäglich 11-21 Uhr', ['2026-12-24', '2026-12-25', '2026-12-27'], 2026);
    expect(h3.get('2026-12-24')).toEqual([]);
    expect(fmt(h3.get('2026-12-25'))).toBe('11:00-18:00');
    expect(fmt(h3.get('2026-12-27'))).toBe('11:00-21:00');
  });
});
