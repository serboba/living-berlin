import { describe, expect, it } from 'vitest';
import {
  TREE_GRID, TreeGroup, decodeTile, encodeTile, lonLatToUtm33, speciesGroup, tileOf, tileOrigin, treeAt, utm33ToLonLat,
  type TreeRecord,
} from '../shared/trees.ts';
import { parseCsv } from '../tools/build-trees.ts';

const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON = 111_320 * Math.cos((52.5 * Math.PI) / 180);

describe('EPSG:25833 → EPSG:4326', () => {
  // Pairs from the Baumbestand WFS itself: the same features requested in EPSG:25833 and with SRSNAME=EPSG:4326.
  const fixtures: [number, number, number, number][] = [
    [394532.25579996203, 5811460.991099669, 13.448284147758432, 52.443151944156845],
    [394541.9242999617, 5811473.217199669, 13.44842247988511, 52.44326368575872],
  ];
  it('matches the WFS server transform to within 1 cm', () => {
    for (const [e, n, lon, lat] of fixtures) {
      const [x, y] = utm33ToLonLat(e, n);
      expect(Math.abs(x - lon) * M_PER_DEG_LON).toBeLessThan(0.01);
      expect(Math.abs(y - lat) * M_PER_DEG_LAT).toBeLessThan(0.01);
    }
  });
  it('puts the central meridian at 15° E', () => {
    const [lon] = utm33ToLonLat(500_000, 5_800_000);
    expect(lon).toBeCloseTo(15, 9);
  });
  it('round-trips across Berlin to under a millimetre', () => {
    for (const [lon, lat] of [[13.08, 52.34], [13.405, 52.52], [13.76, 52.68], [13.2, 52.6]]) {
      const [e, n] = lonLatToUtm33(lon, lat);
      const [x, y] = utm33ToLonLat(e, n);
      expect(Math.abs(x - lon) * M_PER_DEG_LON).toBeLessThan(0.001);
      expect(Math.abs(y - lat) * M_PER_DEG_LAT).toBeLessThan(0.001);
    }
  });
  it('lands the Fernsehturm where it belongs', () => {
    // ETRS89/UTM33 of the TV tower is about E 392 300, N 5 820 600
    const [lon, lat] = utm33ToLonLat(392_330, 5_820_640);
    expect(lon).toBeGreaterThan(13.40); expect(lon).toBeLessThan(13.42);
    expect(lat).toBeGreaterThan(52.51); expect(lat).toBeLessThan(52.53);
  });
});

describe('tree tiles', () => {
  const [ix, iy] = tileOf(13.405, 52.52);
  const [lon0, lat0] = tileOrigin(ix, iy);
  const recs: TreeRecord[] = [
    { lon: lon0 + 0.0011, lat: lat0 + 0.0007, species: 3, height: 17.5, crown: 9, trunk: 212, year: 1987, street: false },
    { lon: lon0 + 0.0199, lat: lat0 + 0.0124, species: 0, height: 0, crown: 0, trunk: 0, year: 0, street: true },
    { lon: lon0, lat: lat0, species: 916, height: 40, crown: 30, trunk: 640, year: 1850, street: true },
  ];
  const bytes = encodeTile(ix, iy, recs);

  it('is 40 bytes of header plus 10 bytes per tree', () => {
    expect(bytes.byteLength).toBe(40 + 10 * recs.length);
  });
  it('decodes what was encoded (street trees first)', () => {
    const t = decodeTile(bytes);
    expect(t.count).toBe(3);
    expect(t.streetCount).toBe(2);
    const out = [0, 1, 2].map((i) => treeAt(t, i));
    const expected = [recs[1], recs[2], recs[0]];
    out.forEach((r, i) => {
      const e = expected[i];
      // u16 quantisation over a ~1.4 km tile: a few centimetres at most
      expect(Math.abs(r.lon - e.lon) * M_PER_DEG_LON).toBeLessThan(0.05);
      expect(Math.abs(r.lat - e.lat) * M_PER_DEG_LAT).toBeLessThan(0.05);
      expect(r.species).toBe(e.species);
      expect(r.height).toBe(e.height);
      expect(r.crown).toBe(e.crown);
      expect(Math.abs(r.trunk - e.trunk)).toBeLessThanOrEqual(2);
      expect(r.year).toBe(e.year);
      expect(r.street).toBe(e.street);
    });
  });
  it('decodes from an unaligned view and rejects junk', () => {
    const shifted = new Uint8Array(bytes.byteLength + 1);
    shifted.set(bytes, 1);
    expect(decodeTile(shifted.subarray(1)).count).toBe(3);
    expect(() => decodeTile(new Uint8Array(40))).toThrow();
  });
  it('maps points to the grid', () => {
    expect(tileOf(TREE_GRID.lon0 + 0.001, TREE_GRID.lat0 + 0.001)).toEqual([0, 0]);
    expect(tileOf(13.405, 52.52)).toEqual([16, 14]);
  });
});

describe('species groups and CSV', () => {
  it('sorts genera into crown groups', () => {
    expect(speciesGroup('Tilia', 'Tilia cordata', 'Laubbäume')).toBe(TreeGroup.Deciduous);
    expect(speciesGroup('Pinus', 'Pinus sylvestris', 'Nadelbäume')).toBe(TreeGroup.Conifer);
    expect(speciesGroup('Larix', 'Larix decidua', 'Nadelbäume')).toBe(TreeGroup.DeciduousConifer);
    expect(speciesGroup('Ilex', 'Ilex aquifolium', 'Laubbäume')).toBe(TreeGroup.Evergreen);
    expect(speciesGroup('Prunus', "Prunus laurocerasus 'Caucasica'", 'Laubbäume')).toBe(TreeGroup.Evergreen);
    expect(speciesGroup('Prunus', 'Prunus avium', 'Laubbäume')).toBe(TreeGroup.Deciduous);
    expect(speciesGroup('', '', '')).toBe(TreeGroup.Unknown);
  });
  it('parses quoted CSV fields with commas', () => {
    const rows = parseCsv('FID,art_dtsch,geom\nx.1,"Berg-Ahorn, Weiss-Ahorn",POINT (1 2)\nx.2,"Say ""hi""",\n');
    expect(rows).toEqual([['FID', 'art_dtsch', 'geom'], ['x.1', 'Berg-Ahorn, Weiss-Ahorn', 'POINT (1 2)'], ['x.2', 'Say "hi"', '']]);
  });
});
