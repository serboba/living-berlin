// Landmarks in 3D: binary container shared by the builder (tools/build-landmarks3d.ts) and the web layer
// (web/src/layers/feeds/landmarks3d.ts). One gzipped file for all landmarks, committed at
// web/src/assets/landmarks3d.bin.gz (curated, small, stable), bundled by Vite as a content-hashed asset.
//
// Layout (little endian, before gzip):
//   "LBL1" | u32 header byte length | header JSON (UTF-8), zero-padded to a multiple of 4 |
//   then per landmark, in header order: Int16 pos[n*4] (x east, y north, z up, 0; metres × posScale around the
//   landmark's origin) | Int8 nrm[n*4] (normal × 127, kind: 0 wall, 1 roof) | Uint8 col[n*4] (sRGB r, g, b, material)
//   | Uint32 idx[m*3]. Each block starts 4-byte aligned (16 bytes per vertex).

export const LANDMARKS3D_MAGIC = 'LBL1';

/** Material byte (col[3]); the shader lights, floodlights and glows by these. */
export const LM_MAT = {
  masonry: 0, // stone, plaster: floodlit warm at night
  copper: 1, // verdigris roofs and domes
  gold: 2, // gilded: bright, glows softly at night
  glass: 3, // dark glass
  glassLit: 4, // glass lit from inside at night (Reichstag dome)
  steel: 5,
  beacon: 6, // red aviation lights
  glassBlue: 7, // the blue glass walls of the new Kaiser-Wilhelm-Gedächtniskirche, lit at night
  brick: 8,
  concrete: 9,
} as const;

export interface Landmark3dInfo {
  key: string;
  name: string;
  wikidata?: string;
  /** lon, lat of the mesh origin (metres offsets are relative to it) */
  origin: [number, number];
  vertices: number;
  triangles: number;
  /** top of the model above ground, metres */
  top: number;
  /** footprint outline rings (lon, lat, rounded to 1e-6): hides the base map's buildings under the model */
  outline: [number, number][][];
  /** OpenFreeMap building feature ids (z14 tiles) covered by the model */
  osmHide: number[];
  /** LoD2 building ids (gml:id) the model uses: the LoD2 pilot drops them while the model is drawn */
  lod2Ids?: string[];
  /** where the geometry comes from (shown in the layer stats / NOTES) */
  sources: string[];
}

export interface Landmarks3dHeader {
  version: number;
  built: string;
  posScale: number;
  attribution: string;
  landmarks: Landmark3dInfo[];
}

export interface Landmark3dMesh { pos: Int16Array; nrm: Int8Array; col: Uint8Array; idx: Uint32Array }

export function encodeLandmarks(header: Landmarks3dHeader, meshes: Landmark3dMesh[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const hLen = Math.ceil(json.length / 4) * 4;
  let total = 8 + hLen;
  for (const m of meshes) total += m.pos.byteLength + m.nrm.byteLength + m.col.byteLength + m.idx.byteLength;
  const out = new Uint8Array(total);
  out.set(new TextEncoder().encode(LANDMARKS3D_MAGIC), 0);
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(json, 8);
  let o = 8 + hLen;
  for (const m of meshes) {
    for (const a of [m.pos, m.nrm, m.col, m.idx]) {
      out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), o);
      o += a.byteLength;
    }
  }
  return out;
}

export function decodeLandmarks(bytes: Uint8Array): { header: Landmarks3dHeader; meshes: Landmark3dMesh[] } {
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== LANDMARKS3D_MAGIC) throw new Error('landmarks3d: bad magic');
  // copy into an aligned buffer so the typed views below are valid
  const buf = bytes.byteOffset % 4 === 0 ? bytes.buffer : bytes.slice().buffer;
  const base = bytes.byteOffset % 4 === 0 ? bytes.byteOffset : 0;
  const len = new DataView(buf, base).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, base + 8, len))) as Landmarks3dHeader;
  let o = base + 8 + Math.ceil(len / 4) * 4;
  const meshes = header.landmarks.map((l) => {
    const n = l.vertices, m = l.triangles;
    const pos = new Int16Array(buf, o, n * 4); o += n * 8;
    const nrm = new Int8Array(buf, o, n * 4); o += n * 4;
    const col = new Uint8Array(buf, o, n * 4); o += n * 4;
    const idx = new Uint32Array(buf, o, m * 3); o += m * 12;
    return { pos, nrm, col, idx };
  });
  if (o !== base + bytes.byteLength) throw new Error(`landmarks3d: size mismatch (${o - base} ≠ ${bytes.byteLength})`);
  return { header, meshes };
}

/** Even-odd point in ring test (any planar coordinates). */
export function pointInRing(r: readonly (readonly number[])[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  }
  return inside;
}

/** Is (lon, lat) inside one of a landmark's outline rings? */
export function inOutline(outline: readonly (readonly (readonly number[])[])[], lon: number, lat: number): boolean {
  return outline.some((r) => pointInRing(r, lon, lat));
}
