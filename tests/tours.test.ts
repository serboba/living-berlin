import { describe, expect, it } from 'vitest';
import { TOURS, VIEWPOINTS, wikiKeys, parseWikiKey, shortBlurb } from '../shared/tours.ts';
import { inBerlin, distM } from '../shared/geo.ts';
import { crossings, sunStatus, hm, rankRides, directionFor, nextDeparture, normName, walkMin } from '../web/src/ui/tour-data.ts';
import { commonsFile, toPage } from '../server/src/feeds/tour-wiki.ts';
import type { Departure, LineRef, LineResult, StationHit } from '../shared/transit-search.ts';

describe('tour data', () => {
  it('has 4 tours with stops in Berlin, close enough to walk or ride between', () => {
    expect(TOURS).toHaveLength(4);
    const ids = new Set<string>();
    for (const t of TOURS) {
      expect(t.stops.length).toBeGreaterThanOrEqual(4);
      t.stops.forEach((s, i) => {
        expect(inBerlin(s.lon, s.lat)).toBe(true);
        expect(s.pitch).toBeLessThanOrEqual(80);
        expect(ids.has(`${t.id}/${s.id}`)).toBe(false);
        ids.add(`${t.id}/${s.id}`);
        if (i) expect(distM(t.stops[i - 1].lon, t.stops[i - 1].lat, s.lon, s.lat)).toBeLessThan(4500);
      });
    }
  });
  it('the Wall tour switches the Berlin Wall layer on (and only that tour)', () => {
    expect(TOURS.find((t) => t.id === 'wall')?.layer).toBe('wall');
    expect(TOURS.filter((t) => t.layer)).toHaveLength(1);
  });
  it('has 8 viewpoints with heights and bearings', () => {
    expect(VIEWPOINTS).toHaveLength(8);
    for (const v of VIEWPOINTS) {
      expect(inBerlin(v.lon, v.lat)).toBe(true);
      expect(v.eyeM).toBeGreaterThan(5);
      expect(v.look).toBeGreaterThanOrEqual(0);
      expect(v.look).toBeLessThan(360);
      expect(v.wiki || v.about).toBeTruthy();
    }
  });
  it('lists every article once, as lang:title', () => {
    const keys = wikiKeys();
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(parseWikiKey(k).lang).toMatch(/^(en|de)$/);
    expect(parseWikiKey('en:Molecule Man (sculpture)')).toEqual({ lang: 'en', title: 'Molecule Man (sculpture)' });
  });
});

describe('shortBlurb', () => {
  const nik = 'The Nikolaiviertel is an old quarter of the German capital of Berlin, founded c. 1200. Together with nearby Cölln, they jointly make up Alt-Berlin, the reconstructed medieval core. It was rebuilt by the GDR in the 1980s with many historic and pseudo-historic buildings around the church.';
  it('cuts at a sentence end and keeps abbreviations', () => {
    const b = shortBlurb(nik, 200);
    expect(b).toBe('The Nikolaiviertel is an old quarter of the German capital of Berlin, founded c. 1200. Together with nearby Cölln, they jointly make up Alt-Berlin, the reconstructed medieval core.');
  });
  it('returns short text unchanged and cuts a single long sentence at a word', () => {
    expect(shortBlurb('Short.', 100)).toBe('Short.');
    expect(shortBlurb('word '.repeat(100), 50).endsWith('…')).toBe(true);
    expect(shortBlurb(null)).toBe('');
  });
});

describe('sun', () => {
  // 14 Dec 2026, Berlin (UTC+1). Sunset ~15:53, sunrise ~08:11 (timeanddate.com: 15:53 / 08:10 for 14 Dec).
  const berlin = (h: number, m = 0) => Date.UTC(2026, 11, 14, h - 1, m);
  it('finds sunrise and sunset within a few minutes of the almanac', () => {
    const xs = crossings(berlin(0), berlin(24), -0.833, 52.52, 13.405);
    expect(xs).toHaveLength(2);
    const [rise, set] = xs;
    expect(rise.rising).toBe(true);
    expect(set.rising).toBe(false);
    expect(Math.abs(rise.t - berlin(8, 11))).toBeLessThan(5 * 60_000);
    expect(Math.abs(set.t - berlin(15, 53))).toBeLessThan(5 * 60_000);
  });
  it('describes the day in words', () => {
    expect(sunStatus(berlin(11)).headline).toMatch(/^Sunset in 4 h \d+ min$/);
    expect(sunStatus(berlin(11)).detail).toMatch(/^Sunset 15:5\d · golden hour from 1[45]:\d\d$/);
    expect(sunStatus(berlin(11)).phase).toBe('day');
    const s = sunStatus(berlin(13, 30));
    expect(s.headline).toMatch(/^Sunset in 2 h \d+ min$/);
    expect(s.detail).toMatch(/golden hour from 1[45]:\d\d/);
    const g = sunStatus(berlin(15, 35));
    expect(g.phase).toBe('golden');
    expect(g.headline).toBe('Golden hour now');
    expect(g.detail).toMatch(/^Sunset in 1\d min \(15:5\d\)$/);
    expect(sunStatus(berlin(16, 10)).phase).toBe('twilight');
    const n = sunStatus(berlin(21));
    expect(n.phase).toBe('night');
    expect(n.headline).toMatch(/^Sunrise in 11 h \d+ min$/);
    expect(n.detail).toMatch(/^Sunrise 08:1\d · sunset was 15:5\d$/);
    expect(sunStatus(berlin(7, 50)).headline).toMatch(/^Sunrise in \d+ min$/);
    expect(hm(berlin(9, 5))).toBe('09:05');
  });
});

describe('getting to the next stop', () => {
  const U5: LineRef = { key: 'ubahn:U5', name: 'U5', mode: 'ubahn', color: '#7e5330' };
  const B100: LineRef = { key: 'bus:100', name: '100', mode: 'bus', color: '#a5027d' };
  const SEV: LineRef = { key: 'bus:U5', name: 'U5', mode: 'bus', color: '#a5027d' };
  const st = (id: number, name: string, lon: number, lat: number, dist: number, lines: LineRef[]): StationHit =>
    ({ kind: 'station', id, name, lon, lat, modes: [...new Set(lines.map((l) => l.mode))], lines, dist });
  const tor = st(1, 'S+U Brandenburger Tor', 13.3809, 52.5164, 220, [U5, B100]);
  const unter = st(2, 'U Unter den Linden', 13.3893, 52.5170, 800, [U5]);
  const insel = st(3, 'U Museumsinsel', 13.3985, 52.5170, 150, [U5, SEV]);
  const lust = st(4, 'Lustgarten', 13.4005, 52.5185, 300, [B100]);

  it('prefers a short walk and a fast line, one option per line, no replacement first', () => {
    const r = rankRides([tor, unter], [insel, lust]);
    expect(r.map((x) => x.line.key)).toEqual(['ubahn:U5', 'bus:100']);
    expect(r[0].from.id).toBe(1);
    expect(r[0].to.id).toBe(3);
    // stations too far away are ignored
    expect(rankRides([{ ...tor, dist: 1200 }], [insel])).toEqual([]);
  });

  const line: LineResult = {
    line: U5, replacement: false, vehicles: [], paths: [], bbox: [0, 0, 0, 0], now: 0,
    directions: [
      { headsign: 'S+U Hauptbahnhof', stops: [{ station: 3, name: 'U Museumsinsel', lon: 0, lat: 0, lines: [] }, { station: 2, name: 'U Unter den Linden', lon: 0, lat: 0, lines: [] }, { station: 1, name: 'S+U Brandenburger Tor', lon: 0, lat: 0, lines: [] }, { station: 9, name: 'S+U Hauptbahnhof', lon: 0, lat: 0, lines: [] }] },
      { headsign: 'U Hönow', stops: [{ station: 9, name: 'S+U Hauptbahnhof', lon: 0, lat: 0, lines: [] }, { station: 1, name: 'S+U Brandenburger Tor', lon: 0, lat: 0, lines: [] }, { station: 2, name: 'U Unter den Linden', lon: 0, lat: 0, lines: [] }, { station: 3, name: 'U Museumsinsel', lon: 0, lat: 0, lines: [] }, { station: 8, name: 'S+U Alexanderplatz', lon: 0, lat: 0, lines: [] }, { station: 7, name: 'U Hönow', lon: 0, lat: 0, lines: [] }] },
    ],
  };
  it('finds the direction and the stops in between', () => {
    expect(directionFor(line, 1, 3)).toEqual({ dir: 1, stops: 2, headsign: 'U Hönow', beyond: ['U Museumsinsel', 'S+U Alexanderplatz', 'U Hönow'] });
    expect(directionFor(line, 3, 1)?.dir).toBe(0);
    expect(directionFor(line, 1, 42)).toBeNull();
  });
  it('picks the next departure in that direction (also short-turn trips)', () => {
    const dep = (headsign: string, t: number, key = 'ubahn:U5', extra: Partial<Departure> = {}): Departure =>
      ({ key: `${headsign}${t}`, line: key === U5.key ? U5 : B100, headsign, t, p: null, delay: null, canceled: false, running: true, ...extra });
    const deps = [dep('S+U Hauptbahnhof', 1000), dep('Hönow', 1100, 'ubahn:U5', { canceled: true }), dep('X', 1150, 'bus:100'), dep('S+U Alexanderplatz (Berlin)', 1200), dep('U Hönow', 1300)];
    const heads = ['U Hönow', 'U Museumsinsel', 'S+U Alexanderplatz', 'U Hönow'];
    expect(nextDeparture(deps, 'ubahn:U5', heads, 900)?.t).toBe(1200);
    expect(nextDeparture(deps, 'ubahn:U5', [], 900)?.t).toBe(1000);
    expect(nextDeparture(deps, 'ubahn:U5', heads, 1250)?.t).toBe(1300);
  });
  it('normalises stop names and estimates walking', () => {
    expect(normName('S+U Alexanderplatz Bhf (Berlin)')).toBe('alexanderplatz');
    expect(normName('U Strausberger Platz')).toBe('strausberger platz');
    expect(normName('Lützowstraße')).toBe('lutzowstr');
    expect(walkMin(800)).toBe(13);
    expect(walkMin(10)).toBe(1);
  });
});

describe('wikipedia-tours connector', () => {
  it('trims a REST summary and links the photo to its file page', () => {
    const p = toPage('en', {
      title: 'Brandenburg Gate', description: '18th-century monument in Berlin', extract: '  The Brandenburg Gate is a monument.  ',
      thumbnail: { source: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a6/Brandenburger_Tor_abends.jpg/330px-Brandenburger_Tor_abends.jpg?utm_source=x', width: 330, height: 220 },
      content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Brandenburg_Gate' } },
    });
    expect(p).toEqual({
      title: 'Brandenburg Gate', description: '18th-century monument in Berlin', extract: 'The Brandenburg Gate is a monument.',
      url: 'https://en.wikipedia.org/wiki/Brandenburg_Gate', lang: 'en',
      thumb: { url: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a6/Brandenburger_Tor_abends.jpg/330px-Brandenburger_Tor_abends.jpg?utm_source=x', w: 330, h: 220, file: 'https://commons.wikimedia.org/wiki/File:Brandenburger_Tor_abends.jpg' },
    });
  });
  it('drops logos and foreign image hosts', () => {
    expect(toPage('en', { title: 'X', thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/en/thumb/1/1a/Fernsehturm_Berlin_logo.png/330px-Fernsehturm_Berlin_logo.png' } })?.thumb).toBeNull();
    expect(toPage('en', { title: 'X', thumbnail: { source: 'https://evil.example/a.jpg' } })?.thumb).toBeNull();
    expect(toPage('en', {})).toBeNull();
    expect(commonsFile('https://upload.wikimedia.org/wikipedia/en/thumb/1/1a/Foo.png/330px-Foo.png')).toBe('https://en.wikipedia.org/wiki/File:Foo.png');
  });
});
