import { describe, expect, it } from 'vitest';
import { TransitEngine, serviceDayBase } from '../shared/transit-engine.ts';
import { TransitSearch, matchScore, normalize, stationName, words } from '../shared/transit-search.ts';
import type { TransitIndex } from '../shared/transit.ts';

describe('search normalisation', () => {
  it('folds case, umlauts and ß', () => {
    expect(normalize('Straußberger Platz')).toBe(normalize('Strausberger Platz'));
    expect(normalize('Schönhauser Allee')).toBe(normalize('Schoenhauser Allee'));
    expect(normalize('Schönhauser Allee')).toBe(normalize('schonhauser allee'));
    expect(normalize('Friedrichstraße')).toBe(normalize('Friedrichstr.'));
    expect(normalize('MEHRINGDAMM')).toBe('mehringdamm');
  });
  it('cleans station names', () => {
    expect(stationName('S+U Alexanderplatz Bhf (Berlin)')).toBe('Alexanderplatz');
    expect(stationName('U Alexanderplatz (Berlin) [Tram]')).toBe('Alexanderplatz');
    expect(stationName('U Mehringdamm (Berlin)')).toBe('Mehringdamm');
    expect(stationName('S+U Berlin Hauptbahnhof')).toBe('Hauptbahnhof');
    expect(stationName('S+U Alexanderplatz Bhf/Memhardstr. (Berlin)')).toBe('Alexanderplatz/Memhardstr.');
  });
  it('ranks prefix matches over substrings over typos', () => {
    const name = words('Alexanderplatz');
    expect(matchScore(name, words('alexanderplatz'))).toBe(100);
    expect(matchScore(name, words('alexanderpl'))).toBe(90);
    expect(matchScore(words('Hermannplatz Urbanstr.'), words('urban'))).toBe(80);
    expect(matchScore(name, words('anderplatz'))).toBe(60);
    expect(matchScore(name, words('alexnderplatz'))).toBe(40);
    expect(matchScore(name, words('zoo'))).toBe(0);
  });
});

// Two routes through "S+U Alexanderplatz": an U-Bahn (poles in the U-Bahn station) and a bus from the stop
// "S+U Alexanderplatz Bhf/Memhardstr." 150 m away; plus a far-away stop that shares a name ("Dorfstr.").
function index(): TransitIndex {
  return {
    version: 1, generated: 'test', source: 'test', feedStart: '20261210', days: 8,
    routes: [
      { id: 'u', name: 'U2', type: 400, mode: 'ubahn', color: '#DA421E' },
      { id: 'b', name: '100', type: 700, mode: 'bus', color: '#8e44ad' },
    ],
    stops: [
      { name: 'U Senefelderplatz (Berlin)', lon: 13.4125, lat: 52.5325 }, // 0
      { name: 'S+U Alexanderplatz Bhf (Berlin)', lon: 13.4115, lat: 52.5215 }, // 1
      { name: 'U Alexanderplatz (Berlin) [U2]', lon: 13.4120, lat: 52.5218 }, // 2 (another pole)
      { name: 'U Klosterstr. (Berlin)', lon: 13.4130, lat: 52.5170 }, // 3
      { name: 'S+U Alexanderplatz Bhf/Memhardstr. (Berlin)', lon: 13.4105, lat: 52.5228 }, // 4
      { name: 'Dorfstr. (Berlin)', lon: 13.30, lat: 52.45 }, // 5
      { name: 'Dorfstr. (Berlin)', lon: 13.60, lat: 52.60 }, // 6
    ],
    shapes: [],
    patterns: [
      { r: 0, s: -1, h: 'U Klosterstr. (Berlin)', st: [0, 1, 3], d: [0, 1200, 1700] },
      { r: 0, s: -1, h: 'U Senefelderplatz (Berlin)', st: [3, 2, 0], d: [0, 500, 1700] },
      { r: 1, s: -1, h: 'Dorfstr.', st: [4, 5, 6], d: [0, 9000, 30000] },
    ],
    profiles: [[0, 0, 120, 150, 240, 240], [0, 0, 1500, 1500, 3000, 3000]],
    services: [Buffer.from([0xff]).toString('base64')],
    trips: {
      id: ['u1', 'u2', 'u3', 'b1'],
      p: [0, 0, 1, 2], f: [0, 0, 0, 1], v: [0, 0, 0, 0],
      t0: [12 * 3600, 12 * 3600 + 600, 12 * 3600 + 300, 12 * 3600 + 120],
    },
  };
}

describe('stations and departures', () => {
  const s = new TransitSearch(new TransitEngine(index()));
  const base = serviceDayBase('20261213');
  const at = (sec: number) => (base + sec) * 1000;

  it('groups poles by cleaned name and merges nearby "X/Y" stops', () => {
    expect(s.stationOf(1)).toBe(s.stationOf(2));
    expect(s.stationOf(4)).toBe(s.stationOf(1)); // Alexanderplatz/Memhardstr. → Alexanderplatz
    expect(s.stationOf(5)).not.toBe(s.stationOf(6)); // same name, 25 km apart
    const r = s.search('alexanderpl');
    expect(r.stations[0].name).toBe('Alexanderplatz');
    expect(r.stations[0].modes).toEqual(['ubahn', 'bus']);
    expect(r.stations[0].lines.map((l) => l.name)).toEqual(['U2', '100']);
  });
  it('finds lines by name', () => {
    expect(s.search('u2').lines.map((l) => l.key)).toEqual(['ubahn:U2']);
    expect(s.search('100').lines[0].key).toBe('bus:100');
  });
  it('lists departures in time order, skipping trips that end here', () => {
    const id = s.search('Alexanderplatz').stations[0].id;
    const d = s.departures(id, at(12 * 3600), null)!;
    // b1 12:02, u1 12:02:30, u3 (towards Senefelderplatz) 12:07:30, u2 12:12:30
    expect(d.departures.map((x) => x.key.split('|')[0])).toEqual(['b1', 'u1', 'u3', 'u2']);
    expect(d.departures[1].t).toBe(base + 12 * 3600 + 150);
    expect(d.departures[1].p).toBeNull(); // no realtime: timetable
    expect(d.departures[0].headsign).toBe('Dorfstr.');
    // nothing departs from the far "Dorfstr." where the bus ends
    expect(s.departures(s.stationOf(6), at(12 * 3600), null)!.departures).toHaveLength(0);
  });
  it('applies realtime delays and marks running vehicles', () => {
    const id = s.stationOf(1);
    const t0 = base + 12 * 3600;
    const rt = { feedTime: t0, trips: new Map([['u1|20261213', { canceled: false, stops: [[0, null, t0 + 60] as [number, number | null, number | null]] }]]) };
    const d = s.departures(id, at(12 * 3600 + 90), rt)!;
    const u1 = d.departures.find((x) => x.key.startsWith('u1'))!;
    expect(u1.delay).toBe(60);
    expect(u1.p).toBe(t0 + 150 + 60);
    expect(u1.running).toBe(true);
    expect(d.departures.find((x) => x.key.startsWith('u2'))!.running).toBe(false);
  });
  it('drops departures that have left', () => {
    const d = s.departures(s.stationOf(1), at(12 * 3600 + 400), null)!;
    expect(d.departures.map((x) => x.key.split('|')[0])).toEqual(['u3', 'u2']);
  });
  it('shows a line with both directions and its vehicles', () => {
    const l = s.line('ubahn:U2', at(12 * 3600 + 60), null)!;
    expect(l.directions.map((d) => d.stops.map((x) => x.name))).toEqual([
      ['Senefelderplatz', 'Alexanderplatz', 'Klosterstr.'],
      ['Klosterstr.', 'Alexanderplatz', 'Senefelderplatz'],
    ]);
    expect(l.vehicles).toHaveLength(1);
    expect(l.vehicles[0]).toMatchObject({ key: 'u1|20261213', dir: 0, idx: 1, at: false });
    const later = s.line('ubahn:U2', at(12 * 3600 + 400), null)!;
    expect(later.vehicles.find((v) => v.key.startsWith('u3'))).toMatchObject({ dir: 1, idx: 1, at: false });
  });
  it('lists every station for the map layer', () => {
    const st = s.stations();
    expect(st.id.length).toBe(s.stationCount);
    const i = st.name.indexOf('Alexanderplatz');
    expect(st.modes[i] & 1).toBe(1); // U-Bahn
  });
});
