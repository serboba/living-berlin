import fs from 'node:fs';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MeshBuilder, orientedRoof, radial, PROFILES, minAreaRect, roundOff, centroid, parseDirection, type Ring } from '../tools/landmark-geom.ts';
import { parseColour } from '../tools/build-landmarks3d.ts';
import { decodeLandmarks, encodeLandmarks, inOutline } from '../shared/landmarks3d.ts';
import { farIdsUnder } from '../web/src/layers/feeds/landmarks3d.ts';

const earcut = async () => (await import('earcut' as string)).default;
const S = { rgb: [200, 180, 150] as [number, number, number], mat: 0 };
const zs = (mb: MeshBuilder) => mb.pos.filter((_, i) => i % 3 === 2);

describe('landmark geometry', () => {
  const rect: Ring = [[-10, -5], [10, -5], [10, 5], [-10, 5]];

  it('finds the minimum-area rectangle of a rotated box', () => {
    const a = Math.PI / 6;
    const r = rect.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as [number, number]);
    const o = minAreaRect(r);
    expect(o.hu).toBeCloseTo(10, 6);
    expect(o.hv).toBeCloseTo(5, 6);
    expect(Math.abs(o.a[0] * Math.cos(a) + o.a[1] * Math.sin(a))).toBeCloseTo(1, 6);
  });

  it('builds a gabled roof whose ridge runs along the long side, with gable walls', async () => {
    const mb = new MeshBuilder();
    expect(orientedRoof(mb, await earcut(), [rect], 0, 10, 4, 'gabled', false, S, S)).toBe(true);
    expect(Math.max(...zs(mb))).toBeCloseTo(14, 6);
    // ridge points (z = 14) all lie on y = 0, from x = -10 to 10 (gable ends close up to the ridge)
    const ridge: number[] = [];
    for (let i = 0; i < mb.pos.length; i += 3) if (Math.abs(mb.pos[i + 2] - 14) < 1e-6) { expect(mb.pos[i + 1]).toBeCloseTo(0, 6); ridge.push(mb.pos[i]); }
    expect(Math.min(...ridge)).toBeCloseTo(-10, 6);
    expect(Math.max(...ridge)).toBeCloseTo(10, 6);
  });

  it('builds a hipped roof with a shortened ridge (straight skeleton of a rectangle)', async () => {
    const mb = new MeshBuilder();
    orientedRoof(mb, await earcut(), [rect], 0, 10, 5, 'hipped', false, S, S);
    const ridge: number[] = [];
    for (let i = 0; i < mb.pos.length; i += 3) if (Math.abs(mb.pos[i + 2] - 15) < 1e-6) ridge.push(mb.pos[i]);
    expect(Math.min(...ridge)).toBeCloseTo(-5, 6);
    expect(Math.max(...ridge)).toBeCloseTo(5, 6);
    // walls stay at eave height all around
    for (let i = 0; i < mb.pos.length; i += 3) if (Math.abs(Math.abs(mb.pos[i]) - 10) < 1e-6) expect(mb.pos[i + 2]).toBeLessThanOrEqual(10 + 1e-6);
  });

  it('revolves a dome fitted to a round footprint, normals pointing outward', () => {
    const c: [number, number] = [0, 0];
    const ring = roundOff(Array.from({ length: 12 }, (_, i) => [8 * Math.cos(i / 1.91), 8 * Math.sin(i / 1.91)] as [number, number]), c);
    expect(ring.length).toBe(32);
    const mb = new MeshBuilder();
    radial(mb, ring, centroid(ring), 20, 8, PROFILES.dome, S);
    expect(Math.max(...zs(mb))).toBeCloseTo(28, 6);
    for (let v = 0; v < mb.pos.length / 3; v++) {
      const [x, y, z] = [mb.pos[v * 3], mb.pos[v * 3 + 1], mb.pos[v * 3 + 2] - 20];
      const [nx, ny, nz] = [mb.nrm[v * 4], mb.nrm[v * 4 + 1], mb.nrm[v * 4 + 2]];
      expect(x * nx + y * ny + z * nz).toBeGreaterThan(0);
    }
  });

  it('parses OSM colours and directions', () => {
    expect(parseColour('#81B79B')).toEqual([0x81, 0xb7, 0x9b]);
    expect(parseColour('A38363')).toEqual([0xa3, 0x83, 0x63]);
    expect(parseColour('tan')).toEqual([0xd2, 0xb4, 0x8c]);
    expect(parseColour('nonsense')).toBeNull();
    expect(parseDirection('NNW')).toBe(337.5);
    expect(parseDirection('231.5')).toBe(231.5);
  });
});

describe('landmarks3d asset', () => {
  it('round-trips the container format', () => {
    const header = { version: 1, built: 'x', posScale: 32, attribution: 'a', landmarks: [{ key: 'k', name: 'K', origin: [13.4, 52.5] as [number, number], vertices: 3, triangles: 1, top: 1, outline: [[[13.4, 52.5], [13.41, 52.5], [13.41, 52.51]]] as [number, number][][], osmHide: [1], sources: [] }] };
    const mesh = { pos: Int16Array.from([0, 0, 0, 0, 32, 0, 0, 0, 0, 32, 0, 0]), nrm: Int8Array.from([0, 0, 127, 1, 0, 0, 127, 1, 0, 0, 127, 1]), col: Uint8Array.from([1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3, 0]), idx: Uint32Array.from([0, 1, 2]) };
    const d = decodeLandmarks(encodeLandmarks(header, [mesh]));
    expect(d.header.landmarks[0].key).toBe('k');
    expect(Array.from(d.meshes[0].pos)).toEqual(Array.from(mesh.pos));
    expect(Array.from(d.meshes[0].idx)).toEqual([0, 1, 2]);
  });

  it('ships the committed asset with the iconic landmarks at their documented heights', () => {
    const { header, meshes } = decodeLandmarks(new Uint8Array(zlib.gunzipSync(fs.readFileSync('web/src/assets/landmarks3d.bin.gz'))));
    const top = (k: string) => header.landmarks.find((l) => l.key === k)!.top;
    expect(header.landmarks.length).toBeGreaterThanOrEqual(20);
    expect(top('fernsehturm')).toBeCloseTo(368, 0); // Wikidata P2048
    expect(top('berliner-dom')).toBeCloseTo(98, 0);
    expect(top('siegessaeule')).toBeCloseTo(67, 0);
    expect(top('kaiser-wilhelm-gedaechtniskirche')).toBeCloseTo(71, 0);
    for (const [i, l] of header.landmarks.entries()) {
      expect(l.triangles, l.key).toBeGreaterThan(100);
      expect(meshes[i].idx.length).toBe(l.triangles * 3);
      // the outline contains the mesh origin's neighbourhood (the model stands on its footprint)
      expect(l.outline.length).toBeGreaterThan(0);
    }
  });

  it('picks far-skyline features standing on a landmark, not big blocks around it', () => {
    const outline = [[[13.0, 52.0], [13.001, 52.0], [13.001, 52.001], [13.0, 52.001]]] as [number, number][][];
    expect(inOutline(outline, 13.0005, 52.0005)).toBe(true);
    const sq = (x0: number, y0: number, s: number) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]] });
    const ids = farIdsUnder([
      { id: 1, geometry: sq(13.0002, 52.0002, 0.0005) }, // on it
      { id: 11, geometry: sq(12.99, 51.99, 0.03) }, // a huge block around it
      { id: 21, geometry: sq(13.01, 52.01, 0.0005) }, // elsewhere
    ], [outline]);
    expect(ids).toEqual([1]);
  });
});
