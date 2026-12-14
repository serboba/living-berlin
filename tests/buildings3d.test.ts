import { describe, expect, it } from 'vitest';
import { buildTileMesh, encodeTile, inRing, lathe, lonLatToUtm33, newell, parseBuildings, triangulate, utm33ToLonLat } from '../tools/build-buildings3d.ts';
import { decodeTile, lightDirENU, withPilotHidden } from '../web/src/layers/feeds/buildings3d.ts';

const earcut = async () => (await import('earcut' as string)).default;

describe('buildings3d pipeline', () => {
  it('projects EPSG:25833 both ways (Brandenburger Tor)', () => {
    const [e, n] = lonLatToUtm33(13.3777, 52.51628);
    expect(e).toBeCloseTo(389917.8, 0);
    expect(n).toBeCloseTo(5819699.7, 0);
    const [lon, lat] = utm33ToLonLat(e, n);
    expect(lon).toBeCloseTo(13.3777, 7);
    expect(lat).toBeCloseTo(52.51628, 7);
  });

  it('parses a CityGML building and triangulates walls, roofs and holes', async () => {
    const ring = (pts: number[][]) => pts.flat().join(' ');
    const g = [[0, 0, 30], [10, 0, 30], [10, 10, 30], [0, 10, 30], [0, 0, 30]].map(([x, y, z]) => [391000 + x, 5820000 + y, z]);
    const roof = g.map(([x, y]) => [x, y, 40]).reverse();
    const surf = (kind: string, pts: number[][]) => `<bldg:boundedBy><bldg:${kind} gml:id="s"><bldg:lod2MultiSurface><gml:MultiSurface><gml:surfaceMember><gml:Polygon gml:id="p"><gml:exterior><gml:LinearRing><gml:posList srsDimension="3">${ring(pts)}</gml:posList></gml:LinearRing></gml:exterior></gml:Polygon></gml:surfaceMember></gml:MultiSurface></bldg:lod2MultiSurface></bldg:${kind}></bldg:boundedBy>`;
    const wall = [g[0], g[1], [g[1][0], g[1][1], 40], [g[0][0], g[0][1], 40], g[0]];
    const xml = `<core:cityObjectMember><bldg:Building gml:id="B1"><bldg:function>31001_1010</bldg:function><bldg:roofType>1000</bldg:roofType><bldg:measuredHeight uom="m">10</bldg:measuredHeight>${surf('GroundSurface', g)}${surf('RoofSurface', roof)}${surf('WallSurface', wall)}${surf('ClosureSurface', wall)}</bldg:Building></core:cityObjectMember>`;
    const [b] = parseBuildings(xml);
    expect(b).toMatchObject({ id: 'B1', fn: '31001_1010', height: 10, roofType: '1000' });
    expect(b.polys.map((p) => p.kind)).toEqual(['ground', 'roof', 'wall']);
    const mesh = buildTileMesh(await earcut(), [b], utm33ToLonLat(391005, 5820005));
    expect(mesh.idx.length).toBe(12); // roof 2 + wall 2 triangles, ground skipped
    const zs = Array.from(mesh.pos).filter((_, i) => i % 4 === 2).map((v) => v / 32);
    expect(Math.min(...zs)).toBe(0); // heights relative to the building's ground
    expect(Math.max(...zs)).toBe(10);
    const kinds = new Set(Array.from(mesh.nrm).filter((_, i) => i % 4 === 3));
    expect(kinds).toEqual(new Set([0, 1]));
    // round trip through the file layout
    const buf = encodeTile(mesh);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const d = decodeTile(ab, mesh.pos.length / 4, mesh.idx.length / 3);
    expect(Array.from(d.idx)).toEqual(Array.from(mesh.idx));
    expect(Array.from(d.pos)).toEqual(Array.from(mesh.pos));
  });

  it('triangulates a polygon with a hole, wound to its normal', async () => {
    const outer = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0];
    const hole = [3, 3, 0, 3, 6, 0, 6, 6, 0, 6, 3, 0];
    const n = newell(outer);
    expect(n).toEqual([0, 0, 1]);
    const tri = triangulate(await earcut(), [outer, hole], n);
    let area = 0;
    for (let i = 0; i < tri.length; i += 9) area += ((tri[i + 3] - tri[i]) * (tri[i + 7] - tri[i + 1]) - (tri[i + 6] - tri[i]) * (tri[i + 4] - tri[i + 1])) / 2;
    expect(area).toBeCloseTo(100 - 9, 6); // all counter-clockwise around +z
  });

  it('builds lathes with outward normals and tests rings', () => {
    const { tri, nrm } = lathe(0, 0, 0, [[0, 5], [10, 5]], 8);
    expect(tri.length).toBe(8 * 6 * 3);
    for (let i = 0; i < tri.length; i += 3) expect(tri[i] * nrm[i] + tri[i + 1] * nrm[i + 1]).toBeGreaterThan(0);
    expect(inRing([[0, 0], [1, 0], [1, 1], [0, 1]], 0.5, 0.5)).toBe(true);
    expect(inRing([[0, 0], [1, 0], [1, 1], [0, 1]], 1.5, 0.5)).toBe(false);
  });
});

describe('buildings3d web layer', () => {
  it('wraps and unwraps the OSM building filter', () => {
    const base = ['!', ['has', 'hide_3d']];
    const wrapped = withPilotHidden(base, [1, 2, 3])!;
    expect(wrapped[0]).toBe('all');
    expect(wrapped[1]).toEqual(base);
    expect(withPilotHidden(withPilotHidden(wrapped, [4]), null)).toEqual(base); // idempotent, never nests
    expect(withPilotHidden(base, [])).toEqual(base);
  });

  it('points the light the way MapLibre lights fill-extrusions (south sun → south walls)', () => {
    const [x, y, z] = lightDirENU([1.5, 180, 45]);
    expect(x).toBeCloseTo(0, 6);
    expect(y).toBeLessThan(0);
    expect(z).toBeGreaterThan(0);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1.5, 6);
  });
});
