import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { clipRing, decodeFar, decodeMvtLayer, encodeFar, farToGeoJSON, ringArea, snapRing, type FarBuilding } from '../shared/far-buildings.ts';
import { BERLIN } from '../shared/geo.ts';
import { FAR_ZOOM, farBuildingLayer, farOpacity } from '../web/src/map/far-buildings.ts';

// ---- a tiny MVT encoder, just enough to build a test tile ----
const varint = (v: number, out: number[]) => { while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); } out.push(v); };
const zz = (v: number) => (v < 0 ? -2 * v - 1 : 2 * v);
const field = (f: number, payload: number[], out: number[]) => { varint((f << 3) | 2, out); varint(payload.length, out); out.push(...payload); };
const str = (s: string) => [...new TextEncoder().encode(s)];
function packed(vals: number[]) { const o: number[] = []; for (const v of vals) varint(v, o); return o; }
function polyGeom(rings: [number, number][][]) {
  const g: number[] = [];
  let x = 0, y = 0;
  for (const r of rings) {
    g.push((1 & 7) | (1 << 3), zz(r[0][0] - x), zz(r[0][1] - y)); x = r[0][0]; y = r[0][1];
    g.push((2 & 7) | ((r.length - 1) << 3));
    for (const [px, py] of r.slice(1)) { g.push(zz(px - x), zz(py - y)); x = px; y = py; }
    g.push(7 | (1 << 3));
  }
  return g;
}
function tile(): Uint8Array {
  const layer: number[] = [];
  field(1, str('building'), layer);
  // feature: render_height = 42 (double), polygon with a hole (outer clockwise in tile px = y down)
  const feat: number[] = [];
  varint((3 << 3) | 0, feat); varint(3, feat);
  field(2, packed([0, 0]), feat);
  field(4, packed(polyGeom([[[0, 0], [100, 0], [100, 100], [0, 100]], [[20, 20], [20, 80], [80, 80], [80, 20]]])), feat);
  field(2, feat, layer);
  field(3, str('render_height'), layer);
  const val: number[] = [];
  varint((3 << 3) | 1, val);
  const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, 42, true);
  val.push(...new Uint8Array(d.buffer));
  field(4, val, layer);
  varint((5 << 3) | 0, layer); varint(4096, layer);
  const out: number[] = [];
  field(3, layer, out);
  return new Uint8Array(out);
}

describe('far buildings', () => {
  it('decodes a vector tile building layer', () => {
    const l = decodeMvtLayer(tile(), 'building')!;
    expect(l.extent).toBe(4096);
    expect(l.features).toHaveLength(1);
    expect(l.features[0].props.render_height).toBe(42);
    expect(l.features[0].rings).toHaveLength(2);
    expect(ringArea(l.features[0].rings[0])).toBeGreaterThan(0); // outer: positive in tile px
    expect(ringArea(l.features[0].rings[1])).toBeLessThan(0);
    expect(decodeMvtLayer(tile(), 'water')).toBeNull();
  });

  it('clips and snaps rings', () => {
    const c = clipRing([[-10, -10], [50, -10], [50, 50], [-10, 50]], 0, 0, 40, 40);
    expect(Math.abs(ringArea(c))).toBeCloseTo(1600);
    // a square with a near-collinear wobble snaps to 4 points
    expect(snapRing([[0, 0], [10.2, 0.4], [20, 0], [20, 20], [0, 20]], 3)).toHaveLength(4);
    expect(snapRing([[0, 0], [1, 0], [1, 1]], 5)).toEqual([]);
  });

  it('round-trips the binary format and builds GeoJSON', () => {
    const frame = { west: 13.08, south: 52.34, kx: 67_800, ky: 110_574 };
    const bs: FarBuilding[] = [
      { height: 22.5, minHeight: 0, rings: [[[0, 0], [30, 0], [30, 30], [0, 30]], [[10, 10], [10, 20], [20, 20], [20, 10]]] },
      { height: 368, minHeight: 4, rings: [[[20_000, 15_000], [20_010, 15_000], [20_010, 15_010]]] },
    ];
    const back = decodeFar(encodeFar(frame, bs));
    expect(back.frame).toEqual(frame);
    expect(back.buildings).toEqual(bs);
    const fc = farToGeoJSON(back);
    expect(fc.features[1].properties.render_height).toBe(368);
    const ring = fc.features[0].geometry.coordinates[0];
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    expect(ring[0]).toEqual([13.08, 52.34]);
  });

  it('layer cross-fades into the detailed buildings', () => {
    const l = farBuildingLayer(['literal', '#fff'] as never) as { maxzoom: number; paint: Record<string, unknown> };
    expect(l.maxzoom).toBe(FAR_ZOOM.max);
    expect(farOpacity(0.5)).toEqual(['interpolate', ['linear'], ['zoom'], 9.5, 0, 10.2, 0.5, 13.9, 0.5, 14.3, 0]);
    expect(FAR_ZOOM.out).toBeLessThan(14); // starts fading before building-3d (minzoom 14) appears
  });

  const asset = 'web/src/assets/far-buildings.bin.gz';
  it.skipIf(!fs.existsSync(asset))('ships a small, city-wide asset', () => {
    const gz = fs.readFileSync(asset);
    expect(gz.length).toBeLessThan(5e6);
    const { frame, buildings } = decodeFar(new Uint8Array(zlib.gunzipSync(gz)));
    expect(buildings.length).toBeGreaterThan(20_000);
    const b = BERLIN.bounds;
    let tall = 0;
    for (const bd of buildings) {
      const [x, y] = bd.rings[0][0];
      const lon = frame.west + x / frame.kx, lat = frame.south + y / frame.ky;
      expect(lon).toBeGreaterThan(b.west - 0.05); expect(lon).toBeLessThan(b.east + 0.05); // whole z13 tiles
      expect(lat).toBeGreaterThan(b.south - 0.05); expect(lat).toBeLessThan(b.north + 0.05);
      expect(bd.height).toBeGreaterThan(bd.minHeight);
      if (bd.height >= 100) tall++;
    }
    expect(tall).toBeGreaterThan(5); // Fernsehturm, Park Inn, Treptowers, …
  });
});
