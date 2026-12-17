// Normalisers for the nature/sky plug-in feeds (rivers, air, power, space, warnings) and the orbit maths.
// Fixtures are trimmed from live responses fetched on 2026-12-13.
import { describe, expect, it } from 'vitest';
import { grow, needsBackfill, normalizeHistory, normalizeStations, trendOf } from '../server/src/feeds/rivers.ts';
import { berlinLocalMs, buildAir, eaqiBand, latestByStation, lqiByStation, normalizeStationList, ubaIdsByEuCode, ubaLatest } from '../server/src/feeds/air.ts';
import { normalizePower, normalizePrice } from '../server/src/feeds/power.ts';
import { buildSpace, checksumOk, parseTle } from '../server/src/feeds/space.ts';
import { mergeAlerts } from '../server/src/feeds/warnings.ts';
import { epochOf, look, nextPass, satrecOf } from '../web/src/layers/feeds/_orbits.ts';

// ---------- PEGELONLINE ----------
const W = (value: number, chars: [string, number][], gz = 28.001, state = 'normal') => ({
  shortname: 'W', unit: 'cm', equidistance: 15,
  currentMeasurement: { timestamp: '2026-12-13T18:30:00+01:00', value, stateMnwMhw: state, stateNswHsw: 'unknown' },
  gaugeZero: { unit: 'm. ü. NHN', value: gz, validFrom: '2019-11-01' },
  characteristicValues: chars.map(([shortname, v]) => ({ shortname, value: v, unit: 'cm' })),
});
const pegelList = [
  { uuid: 'u1', number: '582730', shortname: 'BERLIN-MÜHLENDAMM UP', longname: 'BERLIN-MÜHLENDAMM UP', km: 17.7, agency: 'STANDORT BERLIN',
    longitude: 13.40869, latitude: 52.514897, water: { shortname: 'SOW', longname: 'SPREE-ODER-WASSERSTRASSE' },
    timeseries: [W(275, [['NNW', 217], ['HHW', 436], ['MNW', 272], ['MW', 279], ['MHW', 311]], 28.001)] },
  { uuid: 'u2', shortname: 'BERLIN-MÜHLENDAMM OP', longname: 'BERLIN-MÜHLENDAMM OP', km: 17.9,
    longitude: 13.41146, latitude: 52.51446, water: { shortname: 'SOW', longname: 'SPREE-ODER-WASSERSTRASSE' },
    timeseries: [W(436, [['NNW', 382], ['HHW', 460], ['MNW', 417], ['MW', 432], ['MHW', 446]], 28.0)] },
  { uuid: 'u3', shortname: 'BERLIN-KÖPENICK', longname: 'BERLIN-KÖPENICK', km: 2,
    longitude: 13.58, latitude: 52.44, water: { shortname: 'SOW', longname: 'SPREE-ODER-WASSERSTRASSE' },
    timeseries: [W(90, [['MNW', 83], ['MW', 87], ['MHW', 96]])] },
  // outside the Berlin bbox, but with water temperature: used for waterTemp only
  { uuid: 'u4', shortname: 'POTSDAM', longname: 'POTSDAM', longitude: 13.072071, latitude: 52.399887,
    water: { shortname: 'UHW', longname: 'UNTERE HAVEL-WASSERSTRASSE' },
    timeseries: [W(100, []), { shortname: 'WT', unit: '°C', currentMeasurement: { timestamp: '2026-12-13T18:30:00+01:00', value: 4.1 } }] },
  { uuid: 'u5', shortname: 'NO COORDS', timeseries: [W(1, [])] },
];

describe('rivers (PEGELONLINE)', () => {
  it('grows the kept history from each poll and only backfills when it cannot give a trend', () => {
    const now = Date.parse('2026-12-17T12:00:00Z'), q = 15 * 60_000;
    const full: [number, number][] = Array.from({ length: 24 }, (_, i) => [now - (24 - i) * q, 100 + i]);
    expect(needsBackfill([], now)).toBe(true);
    expect(needsBackfill(full.slice(-4), now)).toBe(true); // only an hour kept
    const h = grow(full, [now, 130], now);
    expect(h.length).toBe(25); // 6 h of 15-min readings plus the new one
    expect(h[h.length - 1]).toEqual([now, 130]);
    expect(grow(h, [now, 130], now).length).toBe(25);
    expect(grow(h, [now + q, 131], now + q).length).toBe(25); // the oldest falls out of the window // the same reading twice is kept once
    expect(needsBackfill(h, now)).toBe(false);
    expect(needsBackfill(h.filter(([t]) => t < now - 3 * 3_600_000 || t > now - 1.5 * 3_600_000), now)).toBe(true); // a gap
  });

  it('keeps Berlin gauges, characteristic values, lock pairs and absolute surface', () => {
    const { gauges, waterTemp } = normalizeStations(pegelList);
    expect(gauges.map((g) => g.name)).toEqual(['Berlin-Köpenick', 'Berlin-Mühlendamm OP', 'Berlin-Mühlendamm UP']);
    const up = gauges.find((g) => g.id === 'u1')!;
    expect(up).toMatchObject({ place: 'Mühlendamm', water: 'Spree', level: 275, mw: 279, mnw: 272, mhw: 311, nnw: 217, hhw: 436,
      state: 'normal', lock: 'Mühlendamm', side: 'lower', t: '2026-12-13T17:30:00.000Z' });
    expect(up.surface).toBeCloseTo(30.751, 3);
    expect(gauges.find((g) => g.id === 'u2')!.side).toBe('upper');
    expect(gauges.find((g) => g.id === 'u3')!.lock).toBeNull();
    expect(waterTemp).toMatchObject({ station: 'Potsdam', water: 'Havel', value: 4.1 });
  });
  it('computes the trend over the last ~2 h', () => {
    const now = Date.parse('2026-12-13T17:30:00Z');
    const hist = normalizeHistory([0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => ({ timestamp: new Date(now - (8 - k) * 900_000).toISOString(), value: 270 + k })));
    expect(trendOf(hist, now)).toEqual({ cmH: 4, trend: 'rising' });
    expect(trendOf(hist.map(([t]) => [t, 300] as [number, number]), now)).toEqual({ cmH: 0, trend: 'steady' });
    expect(trendOf([], now)).toEqual({ cmH: null, trend: null });
  });
});

// ---------- BLUME + UBA ----------
describe('air quality', () => {
  it('maps concentrations to EAQI bands', () => {
    expect(eaqiBand('pm25', 4)).toBe(1);
    expect(eaqiBand('pm25', 15)).toBe(2);
    expect(eaqiBand('no2', 37)).toBe(3);
    expect(eaqiBand('o3', 500)).toBe(6);
    expect(eaqiBand('pm10', null)).toBeNull();
  });
  it('combines BLUME values, LQI and UBA gap-fills', () => {
    const stations = normalizeStationList([
      { name: '010 Wedding', code: 'mc010', codeEu: 'DEBE010', lat: '52.54291000', lng: '13.34926000', active: true, stationgroups: ['background'], measuringEnd: null, address: 'Amrumer Str.' },
      { name: '999 Old', code: 'mc999', lat: '52.5', lng: '13.4', active: false },
    ]);
    expect(stations).toHaveLength(1);
    const comps = {
      pm25: latestByStation([{ datetime: '2026-12-13T17:00:00+01:00', station: 'mc010', value: 7 }, { datetime: '2026-12-13T18:00:00+01:00', station: 'mc010', value: 8 }]),
      pm10: latestByStation([{ datetime: '2026-12-13T18:00:00+01:00', station: 'mc010', value: 9 }]),
      no2: latestByStation([]),
      o3: latestByStation([{ datetime: '2026-12-13T18:00:00+01:00', station: 'mc010', value: 15 }]),
    };
    const lqi = lqiByStation([{ station: 'mc010', data: [{ datetime: '2026-12-13T18:00:00+01:00', station: 'mc010', component: 'lqi', value: 2 }] }]);
    const ids = ubaIdsByEuCode({ data: { 121: ['121', 'DEBE010', 'Berlin Wedding', 'Berlin', '', '1984-11-01', null] } });
    const latest = ubaLatest({ data: { 121: { '2026-12-13 16:00:00': ['2026-12-13 17:00:00', 2, 1, [9, 8, 1, '1.2'], [5, 37, 2, '2.2']] } } });
    const d = buildAir(stations, comps, lqi, Date.parse('2026-12-13T17:40:00Z'), { ids, latest });
    expect(d.stations[0]).toMatchObject({ name: 'Wedding', pm25: 8, pm10: 9, no2: 37, o3: 15, lqi: 2, aqi: 3, dominant: 'no2',
      src: { pm25: 'BLUME', pm10: 'BLUME', no2: 'UBA', o3: 'BLUME' }, t: '2026-12-13T17:00:00.000Z' });
    expect(d.city).toMatchObject({ aqi: 3, label: 'Moderate', worst: 'Wedding', reporting: 1 });
  });
  it('parses Berlin local times across DST', () => {
    expect(new Date(berlinLocalMs('2026-12-13 17:00:00')).toISOString()).toBe('2026-12-13T16:00:00.000Z');
    expect(new Date(berlinLocalMs('2026-07-01 12:00:00')).toISOString()).toBe('2026-07-01T10:00:00.000Z');
  });
});

// ---------- Energy-Charts ----------
describe('power (Energy-Charts)', () => {
  const pp = {
    unix_seconds: [1797170400, 1797171300],
    production_types: [
      { name: 'Cross border electricity trading', data: [-12985, -12000] },
      { name: 'Fossil brown coal / lignite', data: [9413.4, null] },
      { name: 'Fossil gas', data: [8585.3, null] },
      { name: 'Fossil coal-derived gas', data: [421.9, null] },
      { name: 'Wind offshore', data: [4544.2, null] },
      { name: 'Wind onshore', data: [32487.3, null] },
      { name: 'Solar', data: [846.4, null] },
      { name: 'Load', data: [57751.7, null] },
      { name: 'Renewable share of load', data: [77.0, null] },
      { name: 'Renewable share of generation', data: [65.0, null] },
    ],
  };
  it('takes the newest complete slot and groups sources', () => {
    const d = normalizePower(pp);
    expect(d.t).toBe(new Date(1797170400 * 1000).toISOString());
    expect(d.mix.map((m) => [m.kind, m.mw])).toEqual([['wind', 37032], ['lignite', 9413], ['gas', 9007], ['solar', 846]]);
    expect(d).toMatchObject({ loadMw: 57752, renewableShareLoad: 77, renewableShareGen: 65, solarMw: 846.4 });
    expect(() => normalizePower({ unix_seconds: [], production_types: [] })).toThrow();
  });
  it('reads the current price', () => {
    expect(normalizePrice({ data: [{ timestamp: '2026-12-13T18:30:00+01:00', values: { day_ahead_price: 188.82 } }], attributes: { valid_until: '2026-12-13T18:45:00+01:00' } }))
      .toEqual({ eurMwh: 188.82, t: '2026-12-13T17:30:00.000Z', validUntil: '2026-12-13T17:45:00.000Z' });
    expect(normalizePrice({ data: [] })).toBeNull();
  });
});

// ---------- CelesTrak + orbits ----------
const ISS_TLE = ['ISS (ZARYA)             ', '1 25544U 98067A   26347.45204271  .00005199  00000+0  99480-4 0  9994', '2 25544  51.6311 132.8755 0007150 124.8915 235.2746 15.49861261599547'];
const CSS_TLE = ['CSS (TIANHE)', '1 48274U 21035A   26347.37000812  .00015568  00000+0  18819-3 0  9993', '2 48274  41.4712 313.0177 0006713  66.2606 293.8936 15.60348540321159'];

describe('space (CelesTrak)', () => {
  it('parses TLEs and checks checksums', () => {
    expect(checksumOk(ISS_TLE[1])).toBe(true);
    expect(checksumOk(ISS_TLE[1].slice(0, 68) + '0')).toBe(false);
    const t = parseTle([...ISS_TLE, ...CSS_TLE, 'BROKEN', ISS_TLE[1].slice(0, 68) + '1', ISS_TLE[2]].join('\n'));
    expect(t.map((x) => x.norad)).toEqual([25544, 48274]);
  });
  it('dedupes groups and keeps only crewed stations from "stations"', () => {
    const d = buildSpace([
      ['visual', { fetchedAt: 2, from: 'celestrak', text: ISS_TLE.join('\n') }],
      ['stations', { fetchedAt: 1, from: 'celestrak', text: [...ISS_TLE, ...CSS_TLE, 'OTHER', '1 99999U 98067A   26347.45204271  .00005199  00000+0  99480-4 0  9990', '2 99999  51.6311 132.8755 0007150 124.8915 235.2746 15.49861261599540'].join('\n') }],
    ], null);
    expect(d.sats.map((s) => [s.norad, s.group])).toEqual([[25544, 'stations'], [48274, 'stations']]);
    expect(d.sources.map((s) => s.group)).toEqual(['stations']);
  });
  it('predicts ISS passes over Berlin (matches an independent skyfield run)', () => {
    const s = satrecOf(ISS_TLE[1], ISS_TLE[2])!;
    expect(epochOf(s).toISOString().slice(0, 16)).toBe('2026-12-13T10:50');
    const p = nextPass(s, Date.parse('2026-12-13T17:20:00Z'))!;
    // skyfield: above 10° from 05:39 to 05:45 UTC on 14 Dec, max 27°; the next pass peaks at 69°
    expect(new Date(p.rise).toISOString().slice(0, 15)).toBe('2026-12-14T05:3');
    expect(p.maxEl).toBeGreaterThan(26);
    expect(p.maxEl).toBeLessThan(28.5);
    expect(p.visible).toBe(true); // sunlit ISS before dawn
    const p2 = nextPass(s, p.set + 60_000)!;
    expect(Math.round(p2.maxEl)).toBe(69);
    const l = look(s, new Date(p.max))!;
    expect(l.altKm).toBeGreaterThan(400);
    expect(l.altKm).toBeLessThan(440);
    expect(l.speedKmh).toBeGreaterThan(27000);
  });
});

// ---------- DWD warnings ----------
describe('warnings (Bright Sky)', () => {
  const alert = (id: string, sev: string, ev: string, expires = '2026-12-14T09:00:00+00:00') => ({
    id, alert_id: id, onset: '2026-12-13T17:00:00+00:00', expires, severity: sev, urgency: 'immediate', certainty: 'likely', status: 'actual',
    event_en: ev, event_de: ev.toUpperCase(), headline_en: `Official WARNING of ${ev.toUpperCase()}`, description_en: '<b>There is a risk</b> of frost.\n', instruction_en: null,
  });
  it('merges points, drops expired alerts and records areas', () => {
    const d = mergeAlerts([
      { point: ['Mitte', 13.405, 52.52], json: { alerts: [alert('a', 'minor', 'frost'), alert('old', 'severe', 'storm', '2026-12-13T10:00:00Z')], location: { warn_cell_id: 711000101, name: 'Berl. - Mitte' } } },
      { point: ['Köpenick', 13.6, 52.43], json: { alerts: [alert('a', 'minor', 'frost'), alert('b', 'moderate', 'icy surfaces')], location: { warn_cell_id: 711000910, name: 'Berl. - Köpenick' } } },
    ], Date.parse('2026-12-13T18:00:00Z'));
    expect(d.warnings.map((w) => [w.id, w.event, w.level, w.areas])).toEqual([
      ['b', 'Icy surfaces', 2, ['Berl. - Köpenick']],
      ['a', 'Frost', 1, ['Berl. - Mitte', 'Berl. - Köpenick']],
    ]);
    expect(d.warnings[1].description).toBe('There is a risk of frost.');
    expect(d.areas.map((a) => [a.name, a.level, a.cell])).toEqual([['Berl. - Mitte', 1, 711000101], ['Berl. - Köpenick', 2, 711000910]]);
  });
});
