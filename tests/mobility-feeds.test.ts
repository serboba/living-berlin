import { describe, expect, it } from 'vitest';
import { normalizeAdsb, withTrails } from '../server/src/feeds/adsb-aircraft.ts';
import { normalizeDottScooters, normalizeDottZones, normalizeCallABike } from '../server/src/feeds/sharing.ts';
import { normalizeViz, parseVizTime, cleanText, berlinIso } from '../server/src/feeds/viz-roadworks.ts';

// Samples trimmed from live responses fetched on 2026-12-13.

describe('adsb.lol aircraft', () => {
  const raw = {
    now: 1797183512501, total: 4, ctime: 1797183512501, ptime: 0, msg: 'No error',
    ac: [
      { hex: '3c56f7', type: 'adsb_icao', flight: 'EWG43J  ', r: 'D-AEWW', t: 'A320', alt_baro: 2975, alt_geom: 2850, gs: 220.3, track: 228.5, true_heading: 234.75, baro_rate: 2880, geom_rate: 2176, squawk: '1000', category: 'A3', lat: 52.316476, lon: 13.405204, seen: 0, seen_pos: 0.286 },
      { hex: '4ca5a1', flight: 'RYR75AW ', r: 'EI-IFX', t: 'B38M', alt_baro: 'ground', gs: 0, true_heading: 157.5, category: 'A3', lat: 52.365566, lon: 13.495922, seen: 4.1, seen_pos: 19.513 },
      { hex: '3ff0b6', flight: 'B416    ', alt_baro: 'ground', gs: 0, category: 'C2', lat: 52.371037, lon: 13.516159, seen: 9.6, seen_pos: 9.612 },
      { hex: 'abcdef', flight: 'NOPOS', alt_baro: 30000, seen: 1 },
    ],
  };
  it('normalises fields, marks ground traffic, drops surface vehicles and entries without a position', () => {
    const { now, aircraft } = normalizeAdsb(raw);
    expect(now).toBe(1797183512501);
    expect(aircraft.map((a) => a.hex)).toEqual(['3c56f7', '4ca5a1']);
    expect(aircraft[0]).toMatchObject({ flight: 'EWG43J', reg: 'D-AEWW', type: 'A320', ground: false, altBaro: 2975, altGeom: 2850, gs: 220.3, track: 228.5, heading: 234.75, vrate: 2880, squawk: '1000', t: 1797183512215 });
    expect(aircraft[1]).toMatchObject({ ground: true, altBaro: null, altGeom: null, track: null, heading: 157.5, t: 1797183512501 - 19513 });
  });
  it('rejects unexpected responses', () => {
    expect(() => normalizeAdsb({ error: 'quota' })).toThrow();
  });
  it('keeps earlier fixes as a trail across polls', () => {
    const hist = new Map();
    const a1 = withTrails(normalizeAdsb(raw).aircraft, hist, raw.now);
    expect(a1[0].trail).toEqual([]);
    const later = { ...raw, now: raw.now + 180_000, ac: [{ ...raw.ac[0], lat: 52.2, lon: 13.2 }] };
    const a2 = withTrails(normalizeAdsb(later).aircraft, hist, later.now);
    expect(a2[0].trail).toEqual([[13.405204, 52.316476, 2850, 1797183512215]]);
  });
});

describe('Dott GBFS', () => {
  it('compacts scooters inside Berlin', () => {
    const d = normalizeDottScooters({
      last_updated: 1797183485, ttl: 300,
      data: { bikes: [
        { bike_id: 'a', current_range_meters: 13266, current_fuel_percent: 0.72, is_disabled: false, is_reserved: false, last_reported: 1797183112, lat: 52.459982, lon: 13.302403 },
        { bike_id: 'b', current_fuel_percent: 0.5, is_disabled: true, is_reserved: false, lat: 52.5, lon: 13.4 },
        { bike_id: 'c', current_fuel_percent: 0.5, is_disabled: false, is_reserved: false, lat: 48.1, lon: 11.5 },
        { bike_id: 'd', is_disabled: false, is_reserved: false, lat: 52.5, lon: 13.4 },
      ] },
    });
    expect(d.scooters).toEqual([[13.3024, 52.45998, 72, 13.3, 373], [13.4, 52.5, -1, -1, -1]]);
    expect(d.total).toBe(2);
    expect(d.lastUpdated).toBe(1797183485000);
  });
  it('splits geofences into no-parking and hubs-only zones', () => {
    const sq = [[13.40, 52.50], [13.41, 52.50], [13.41, 52.51], [13.40, 52.51], [13.40, 52.50]];
    const z = normalizeDottZones({
      last_updated: 1797183000,
      data: { geofencing_zones: { type: 'FeatureCollection', features: [
        { type: 'Feature', properties: { rules: [{ ride_allowed: false, ride_through_allowed: true, station_parking: false }] }, geometry: { type: 'MultiPolygon', coordinates: [[sq]] } },
        { type: 'Feature', properties: { rules: [{ ride_allowed: false, ride_through_allowed: true, station_parking: true }] }, geometry: { type: 'Polygon', coordinates: [sq] } },
        { type: 'Feature', properties: { rules: [{ ride_allowed: true, ride_through_allowed: true }] }, geometry: { type: 'Polygon', coordinates: [sq] } },
      ] } },
    });
    expect(z.noParking).toHaveLength(1);
    expect(z.hubsOnly).toHaveLength(1);
    expect(z.noParking[0][0].slice(0, 4)).toEqual([13.4, 52.5, 13.41, 52.5]);
    expect(z.noRideThrough).toBe(0);
  });
});

describe('Call a Bike GBFS', () => {
  it('keeps Berlin stations and free bikes', () => {
    const info = { data: { stations: [
      { station_id: 'S1', name: 'Jelbi S+U Jungfernheide / Max-Dohrn-Straße', lat: 52.530879974365234, lon: 13.3005952835083 },
      { station_id: 'S2', name: 'Maarweg (Köln)', lat: 50.9367, lon: 6.9005 },
    ] } };
    const status = { last_updated: 1797183366, data: { stations: [
      { station_id: 'S1', num_bikes_available: 3, num_docks_available: 37, is_installed: true, is_renting: true },
      { station_id: 'S2', num_bikes_available: 3, num_docks_available: 1, is_installed: true, is_renting: true },
    ] } };
    const fbs = { last_updated: 1797183284, data: { bikes: [
      { bike_id: 'B1', lat: 52.52, lon: 13.41, is_reserved: false, is_disabled: false },
      { bike_id: 'B2', lat: 52.53, lon: 13.30, is_reserved: false, is_disabled: false, station_id: 'S1' },
      { bike_id: 'B3', lat: 50.97, lon: 6.95, is_reserved: false, is_disabled: false },
    ] } };
    const c = normalizeCallABike(info, status, fbs);
    expect(c.stations).toEqual([[13.3006, 52.53088, 3, 37, 'Jelbi S+U Jungfernheide / Max-Dohrn-Straße']]);
    expect(c.free).toEqual([[13.41, 52.52]]);
    expect(c.totals).toEqual({ stations: 1, bikesAtStations: 3, freeBikes: 1 });
    expect(c.lastUpdated).toBe(1797183366000);
  });
});

describe('VIZ roadworks', () => {
  it('parses German and local timestamps in Europe/Berlin', () => {
    expect(parseVizTime('31.12.2026 23:59')).toBe('2026-12-31T23:59:00+01:00');
    expect(parseVizTime('2025-07-09T07:00')).toBe('2025-07-09T07:00:00+02:00');
    expect(parseVizTime('2026-07-31T12:49:06+02:00')).toBe('2026-07-31T12:49:06+02:00');
    expect(parseVizTime('')).toBeNull();
    expect(berlinIso(2026, 10, 25, 12, 0)).toBe('2026-10-25T12:00:00+01:00');
  });
  it('cleans message text', () => {
    expect(cleanText('Berlin-Neukölln, Karl-Marx-Straße\nzwischen Jonasstraße  und Thomasstraße<br>Umleitung &amp; mehr ')).toBe('Berlin-Neukölln, Karl-Marx-Straße · zwischen Jonasstraße und Thomasstraße · Umleitung & mehr');
  });
  const line = { type: 'LineString', coordinates: [[13.3816, 52.5198], [13.3830, 52.5200]] };
  const viz = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [13.381611, 52.519789] }, line] },
      properties: { id: '17/2025', lms_id: 'LMS-1', tstore: '2026-10-28T08:43:04Z', subtype: 'Sperrung', icon: 'sperrung', severity: 'Vollsperrung', direction: 'Beidseitig', street: 'Schiffbauerdamm (Mitte)', section: 'in beiden Richtungen zwischen Luisenstraße und Albrechtstraße', total_lanes: 2, closed_lanes: 2, content: 'Leitungsbau, Vollsperrung für Kfz-Verkehr.', validity: { from: '2025-07-09T07:00', to: '2028-08-31T17:00' } } },
  ] };
  const tic = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13.3816, 52.5198] }, properties: { id: 'LMS-1', subtype: 'Sperrung', icon: 'sperrung', severity: null, street: 'Berlin, Schiffbauerdamm', section: 'x', content: 'gesperrt', validity: { from: '', to: '31.12.2028 23:59' } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13.46764, 52.55393] }, properties: { id: 'LMS-2', subtype: 'Gefahr', icon: 'warnung', severity: null, street: 'B2 Berlin', section: 'B2 Berlin, Berliner Allee zwischen Buschallee und Bernkasteler Straße', content: 'Fahrbahn auf einen Fahrstreifen verengt', validity: { from: '16.11.2026 07:00', to: '18.01.2027 23:59' } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13.40, 52.50] }, properties: { id: 'LMS-3', subtype: 'Baustelle', icon: 'baustelle', street: 'Berlin, Badstraße in Höhe Pankstraße', section: 'Berlin, Badstraße in Höhe Pankstraße', content: 'Bauarbeiten', validity: { from: '', to: '01.12.2026 23:59' } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [13.40, 52.50] }, properties: { id: 'LMS-4', subtype: 'Baustelle', icon: 'baustelle', street: 'Berlin, Zukunftsstraße', section: '', content: 'Bauarbeiten', validity: { from: '01.02.2027 07:00', to: '' } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [14.5, 52.3] }, properties: { id: 'LMS-5', subtype: 'Sperrung', street: 'Frankfurt (Oder)', content: 'x', validity: {} } },
  ] };
  it('merges both files, prefers curated items, filters to currently valid events in Berlin', () => {
    const d = normalizeViz(tic, viz, Date.parse('2026-12-13T18:00:00Z'));
    expect(d.events.map((e) => e.id)).toEqual(['17/2025', 'LMS-2']);
    expect(d.counts).toEqual({ closure: 1, roadworks: 0, hazard: 1, disruption: 0, future: 1, expired: 1 });
    expect(d.events[0]).toMatchObject({
      kind: 'closure', severity: 'full', street: 'Schiffbauerdamm (Mitte)', direction: 'both directions', lanes: [2, 2],
      from: '2025-07-09T07:00:00+02:00', to: '2028-08-31T17:00:00+02:00', point: [13.381611, 52.519789], src: 'viz',
      lines: [[13.3816, 52.5198, 13.383, 52.52]],
    });
    expect(d.events[1]).toMatchObject({ kind: 'hazard', street: 'B2 · Berliner Allee', src: 'tic', text: 'Fahrbahn auf einen Fahrstreifen verengt' });
  });
});
