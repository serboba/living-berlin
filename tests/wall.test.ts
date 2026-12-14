// Berlin Wall feed: WFS GeoJSON → flat lines, distance to the course, and the OSM memorial filter.
import { describe, expect, it } from 'vitest';
import { classify, distToLines, lineKm, linesOf, pickMemorials, polygonsOf } from '../server/src/feeds/berlin-wall.ts';

// a straight wall piece along Bernauer Straße-ish (≈ 1.1 km east–west)
const WALL = [[13.39, 52.535, 13.406, 52.535]];

const el = (id: number, lon: number, lat: number, tags: Record<string, string>, type = 'node') => ({ type, id, lon, lat, tags });

describe('Berlin Wall geometry', () => {
  it('reads LineString / MultiLineString features and splits by property', () => {
    const fc = { features: [
      { properties: { objekt: 'Vorderlandmauer' }, geometry: { type: 'LineString', coordinates: [[13.1, 52.4], [13.100004, 52.400004]] } },
      { properties: { objekt: 'Unterwassergrenze' }, geometry: { type: 'MultiLineString', coordinates: [[[13.2, 52.5], [13.21, 52.5]], [[13.3, 52.5]]] } },
    ] };
    expect(linesOf(fc, (p) => p.objekt !== 'Unterwassergrenze')).toEqual([[13.1, 52.4, 13.1, 52.4]]);
    expect(linesOf(fc, (p) => p.objekt === 'Unterwassergrenze')).toEqual([[13.2, 52.5, 13.21, 52.5]]); // 1-point piece dropped
    expect(polygonsOf({ features: [{ geometry: { type: 'Polygon', coordinates: [[[13, 52], [13.1, 52], [13, 52.1], [13, 52]]] } }] })[0][0]).toHaveLength(8);
  });

  it('measures length and distance to the course', () => {
    expect(lineKm(WALL)).toBeCloseTo(1.1, 1);
    expect(distToLines(13.4, 52.535, WALL)).toBeLessThan(1);
    expect(distToLines(13.4, 52.536, WALL)).toBeGreaterThan(105);
    expect(distToLines(13.4, 52.536, WALL)).toBeLessThan(118);
    expect(distToLines(13.38, 52.535, WALL)).toBeGreaterThan(600); // past the end of the segment
  });
});

describe('Berlin Wall memorials', () => {
  it('classifies', () => {
    expect(classify({ historic: 'memorial', memorial: 'cross', name: 'Horst Kullack' })).toBe('victims');
    expect(classify({ historic: 'memorial', name: 'Gedenkstele Maueropfer' })).toBe('victims');
    expect(classify({ historic: 'yes', name: 'Wachturm Schlesischer Busch' })).toBe('tower');
    expect(classify({ historic: 'yes', name: 'Berliner Mauer' }, true)).toBe('remnant');
    expect(classify({ tourism: 'museum', name: 'Mauermuseum' })).toBe('site');
    expect(classify({ amenity: 'place_of_worship', name: 'Kapelle der Versöhnung' }, false, true)).toBe('site');
    expect(classify({ historic: 'memorial', memorial: 'plaque', name: 'Gedenkstein 9. November 1989' })).toBe('memorial');
  });

  it('keeps Wall memorials near the course and drops look-alikes', () => {
    const els = [
      el(1, 13.4, 52.5352, { historic: 'memorial', memorial: 'stele', name: 'Gedenkstele Maueropfer' }),
      el(2, 13.4, 52.5352, { historic: 'memorial', memorial: 'stolperstein', name: 'Stolperstein', inscription: 'Flucht in den Tod' }),
      el(3, 13.4, 52.5351, { historic: 'citywalls', name: 'Berliner Stadtmauer' }),
      el(4, 13.4, 52.5352, { historic: 'memorial', name: 'Gedenkstein Königstr.', inscription: 'Den Opfern der Gestapo 1934, auf der Flucht erschossen' }),
      el(5, 13.4, 52.5352, { historic: 'memorial', name: 'Horst Kullack', inscription: 'am 1. Januar 1972 bei einem Fluchtversuch erschossen' }),
      el(6, 13.4, 52.56, { historic: 'yes', name: 'Grenzbunker' }), // 2.8 km away: generic border word, too far
      el(7, 13.4, 52.545, { tourism: 'museum', name: 'Mauermuseum', wikipedia: 'de:Mauermuseum' }), // 1.1 km, named Wall: kept
      el(8, 13.4, 52.5352, { highway: 'bus_stop', name: 'Gedenkstätte Berliner Mauer' }),
      el(9, 13.4, 52.5353, { tourism: 'information', name: 'East Side Gallery' }),
      el(10, 13.4001, 52.5353, { tourism: 'gallery', name: 'East Side Gallery', wikidata: 'Q313746', wikipedia: 'en:East Side Gallery' }, 'relation'),
    ];
    const ms = pickMemorials(els, WALL);
    const ids = ms.map((m) => m.id).sort();
    expect(ids).toEqual(['n1', 'n5', 'n7', 'r10']);
    const esg = ms.find((m) => m.id === 'r10')!;
    expect(esg.major).toBe(true);
    expect(esg.kind).toBe('site');
    expect(ms.find((m) => m.id === 'n5')!.kind).toBe('victims');
    expect(ms.find((m) => m.id === 'n5')!.inscription).toContain('1972');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Divided Berlin: sectors (dissolve of Ortsteile), crossings, surviving pieces, walk planner
import { DISTRICT_SECTOR, ORTSTEIL_DISTRICT, buildSectors, compareWithWall, dissolve, polygonKm2, ringArea, simplifyRing } from '../server/src/feeds/_sectors.ts';
import { isPiece, pickPieces } from '../server/src/feeds/_wall-pieces.ts';
import { googleMapsUrl, graphHopperUrl, orderStops, walkLength } from '../web/src/layers/feeds/_wall-walk.ts';
import { wallExaggeration } from '../web/src/layers/feeds/wall.ts';
import { markerScale, slabScale, slabsAlong } from '../web/src/layers/feeds/wall-pieces.ts';

const sq = (x: number, y: number, s = 0.01) => [[x, y, x + s, y, x + s, y + s, x, y + s, x, y]];

describe('Berlin sectors', () => {
  it('maps every old borough to a sector and the four sectors to the right boroughs', () => {
    const districts = new Set(Object.values(ORTSTEIL_DISTRICT));
    expect(districts.size).toBe(23); // 20 boroughs of 1990 = 23 incl. Marzahn, Hohenschönhausen, Hellersdorf
    for (const d of districts) expect(DISTRICT_SECTOR[d]).toBeDefined();
    const by = (id: string) => Object.keys(DISTRICT_SECTOR).filter((d) => DISTRICT_SECTOR[d] === id).sort();
    expect(by('fr')).toEqual(['Reinickendorf', 'Wedding']);
    expect(by('uk')).toEqual(['Charlottenburg', 'Spandau', 'Tiergarten', 'Wilmersdorf']);
    expect(by('us')).toHaveLength(6);
    expect(ORTSTEIL_DISTRICT.Gesundbrunnen).toBe('Wedding');
    expect(ORTSTEIL_DISTRICT.Moabit).toBe('Tiergarten');
    expect(ORTSTEIL_DISTRICT.Oberschöneweide).toBe('Köpenick');
  });

  it('dissolves neighbours sharing an edge into one ring and keeps holes', () => {
    const merged = dissolve([sq(13, 52), sq(13.01, 52)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toHaveLength(1);
    expect(ringArea(merged[0][0])).toBeCloseTo(0.0002, 6);
    // a ring of 8 squares around an empty centre → one outer ring + one hole
    const ring = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (i !== 1 || j !== 1) ring.push(sq(13 + i * 0.01, 52 + j * 0.01));
    const r = dissolve(ring);
    expect(r).toHaveLength(1);
    expect(r[0]).toHaveLength(2);
    expect(polygonKm2(r[0])).toBeCloseTo(8 * polygonKm2([sq(13, 52)[0]]), 3);
  });

  it('simplifies a ring but keeps its shape', () => {
    const r = [13, 52, 13.005, 52.00001, 13.01, 52, 13.01, 52.01, 13, 52.01];
    expect(simplifyRing(r, 5).length).toBe(8); // the 1 m kink goes
  });

  it('refuses an unknown Ortsteil rather than guessing', () => {
    expect(() => buildSectors({ features: [{ properties: { nam: 'Atlantis' }, geometry: { type: 'Polygon', coordinates: [[[13, 52], [13.1, 52], [13, 52.1], [13, 52]]] } }] })).toThrow(/Atlantis/);
  });

  it('measures how far the West boundary is from the course', () => {
    const s = [{ id: 'us', polygons: [sq(13, 52, 0.02)] }] as any;
    const c = compareWithWall(s, [[13, 52, 13.02, 52]]); // only the south edge is "Wall"
    expect(c.within100).toBeGreaterThan(20);
    expect(c.within100).toBeLessThan(35);
  });
});

describe('Wall pieces', () => {
  it('keeps the Wall and watchtowers, drops demolished, course markings and other walls', () => {
    expect(isPiece({ barrier: 'wall', wikidata: 'Q5086' })).toBe('wall');
    expect(isPiece({ barrier: 'wall', description: 'erhaltener Abschnitt der Berliner Mauer' })).toBe('wall');
    expect(isPiece({ historic: 'yes', name: 'Wachturm Schlesischer Busch' })).toBe('tower');
    expect(isPiece({ 'demolished:barrier': 'wall', wikidata: 'Q5086' })).toBeNull();
    expect(isPiece({ historic: 'yes', name: 'Berliner Mauer', description: 'Former course of the Berlin wall, some marked with cobblestones' })).toBeNull();
    expect(isPiece({ barrier: 'wall', historic: 'citywalls', name: 'Berliner Stadtmauer' })).toBeNull();
    expect(isPiece({ man_made: 'water_tower', name: 'Wasserturm' })).toBeNull();
    expect(isPiece({ tourism: 'information', name: 'Wachturm BT9' })).toBeNull();
  });

  it('classifies by distance to the 1989 lines and groups touching stretches', () => {
    const wall = [[13.39, 52.535, 13.406, 52.535]];
    const inner = [[13.39, 52.5355, 13.406, 52.5355]];
    const els = [
      { type: 'way', id: 1, tags: { barrier: 'wall', wikidata: 'Q5086' }, geometry: [{ lon: 13.395, lat: 52.535 }, { lon: 13.396, lat: 52.535 }] },
      { type: 'way', id: 2, tags: { barrier: 'wall', wikidata: 'Q5086' }, geometry: [{ lon: 13.396, lat: 52.535 }, { lon: 13.397, lat: 52.535 }] },
      { type: 'way', id: 3, tags: { barrier: 'wall', name: 'Hinterlandmauer' }, geometry: [{ lon: 13.40, lat: 52.5355 }, { lon: 13.401, lat: 52.5355 }] },
      { type: 'node', id: 4, lon: 13.30, lat: 52.45, tags: { historic: 'memorial', name: 'Mauersegment' } },
    ];
    const ps = pickPieces(els as any, { course: wall, wall, inner, area: () => 'Mitte', sites: [] });
    const k = Object.fromEntries(ps.map((p) => [p.id, p]));
    expect(k.w1.kind).toBe('original');
    expect(k.w1.osm).toEqual(['w1', 'w2']);
    expect(k.w1.lengthM).toBeGreaterThan(130);
    expect(k.w3.kind).toBe('hinterland');
    expect(k.n4.kind).toBe('segment');
    expect(k.n4.name).toBe('Wall segments, Mitte');
  });

  it('marks a piece painted when an OSM mural / graffiti artwork stands on it', () => {
    const wall = [[13.39, 52.535, 13.406, 52.535]];
    const els = [
      { type: 'way', id: 1, tags: { barrier: 'wall', wikidata: 'Q5086' }, geometry: [{ lon: 13.395, lat: 52.535 }, { lon: 13.396, lat: 52.535 }] },
      { type: 'way', id: 2, tags: { barrier: 'wall', wikidata: 'Q5086' }, geometry: [{ lon: 13.40, lat: 52.535 }, { lon: 13.401, lat: 52.535 }] },
      { type: 'node', id: 9, lon: 13.3955, lat: 52.53505, tags: { tourism: 'artwork', artwork_type: 'graffiti', name: 'Bild' } },
      { type: 'node', id: 10, lon: 13.30, lat: 52.45, tags: { tourism: 'artwork', artwork_type: 'mural', description: 'Ein auf der Berliner Mauer sitzender Panda' } },
    ];
    const ps = pickPieces(els as any, { course: wall, wall, inner: [], area: () => null, sites: [] });
    const k = Object.fromEntries(ps.map((p) => [p.id, p]));
    expect(ps).toHaveLength(2); // the artwork itself is not a piece
    expect(k.w1.mural).toBe(true);
    expect(k.w2.mural).toBe(false);
  });

  it('stands Wall elements 1.2 m apart along a piece and scales them up when zoomed out', () => {
    const p = { id: 'w1', kind: 'original', paths: [[13.4, 52.5, 13.4 + 12 / 67_766, 52.5]], mural: false } as any; // ~12 m east
    const s = slabsAlong(p);
    expect(s.length).toBeGreaterThanOrEqual(9);
    expect(s.length).toBeLessThanOrEqual(11);
    expect(Math.abs(s[0].yaw)).toBeLessThan(1);
    expect(markerScale(11)).toBeGreaterThan(markerScale(14));
    expect(markerScale(11) * 3.6 / (47_650 / 2 ** 11)).toBeGreaterThan(25); // ≥ 25 px tall at the city view
    expect(slabScale(19)).toBe(1);
    expect(slabScale(15)).toBeGreaterThan(6);
  });

  it('plans a walk nearest-first with links', () => {
    const start = { lon: 13.4, lat: 52.5 };
    const stops = [{ id: 'b', name: 'B', lon: 13.42, lat: 52.5 }, { id: 'a', name: 'A', lon: 13.41, lat: 52.5 }];
    const o = orderStops(start, stops);
    expect(o.map((s) => s.id)).toEqual(['a', 'b']);
    const w = walkLength(start, o);
    expect(w.m).toBeGreaterThan(1300);
    expect(w.m).toBeLessThan(1400);
    expect(w.min).toBe(Math.round(w.m / 80));
    expect(googleMapsUrl(start, o)).toContain('travelmode=walking');
    expect(decodeURIComponent(googleMapsUrl(start, o))).toContain('waypoints=52.500000,13.410000');
    expect(graphHopperUrl(start, o).match(/point=/g)).toHaveLength(3);
  });

  it('exaggerates the historic wall at city zoom only', () => {
    expect(wallExaggeration(11)).toBe(8);
    expect(wallExaggeration(17)).toBe(1);
    expect(wallExaggeration(15)).toBeGreaterThan(1);
    expect(wallExaggeration(15)).toBeLessThan(8);
  });
});
