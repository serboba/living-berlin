// Far skyline: a generalised, city-wide copy of the OSM building footprints, so Berlin keeps its 3D silhouette when
// zoomed out below z13 (where OpenFreeMap's `building` layer stops). Built by tools/build-far-buildings.ts from the
// OpenFreeMap z13 vector tiles, rendered by web/src/map/far-buildings.ts. Data © OpenStreetMap contributors (ODbL).
//
// Binary format (then gzip), little endian:
//   "LBF1"  magic
//   u32     building count
//   f64 x4  west, south (degrees), kx, ky (metres per degree lon / lat): lon = west + x / kx, lat = south + y / ky
//   then per building, all unsigned LEB128 varints (s = zigzag signed):
//     height (0.5 m units), min height (0.5 m units), ring count, then per ring: point count, points as s(dx) s(dy)
//     in whole metres, delta from the previous point (the delta chain runs across rings and buildings).
//   The first ring is the outer ring, the rest are holes.

export const FAR_MAGIC = 'LBF1';

export interface FarBuilding {
  height: number; // metres
  minHeight: number; // metres
  /** rings in local whole metres from (west, south); first is outer */
  rings: [number, number][][];
}

export interface FarFrame { west: number; south: number; kx: number; ky: number }

// ---------- varints ----------
class Writer {
  buf = new Uint8Array(1 << 20);
  len = 0;
  private grow(n: number) {
    if (this.len + n <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    b.set(this.buf.subarray(0, this.len));
    this.buf = b;
  }
  u(v: number) {
    this.grow(10);
    v = Math.floor(v);
    while (v >= 0x80) { this.buf[this.len++] = (v & 0x7f) | 0x80; v = Math.floor(v / 128); }
    this.buf[this.len++] = v;
  }
  s(v: number) { this.u(v < 0 ? -2 * v - 1 : 2 * v); }
  bytes(b: Uint8Array) { this.grow(b.length); this.buf.set(b, this.len); this.len += b.length; }
}

export function encodeFar(frame: FarFrame, buildings: FarBuilding[]): Uint8Array {
  const w = new Writer();
  const head = new Uint8Array(40);
  const dv = new DataView(head.buffer);
  for (let i = 0; i < 4; i++) head[i] = FAR_MAGIC.charCodeAt(i);
  dv.setUint32(4, buildings.length, true);
  dv.setFloat64(8, frame.west, true);
  dv.setFloat64(16, frame.south, true);
  dv.setFloat64(24, frame.kx, true);
  dv.setFloat64(32, frame.ky, true);
  w.bytes(head);
  let px = 0, py = 0;
  for (const b of buildings) {
    w.u(Math.round(b.height * 2));
    w.u(Math.round(b.minHeight * 2));
    w.u(b.rings.length);
    for (const r of b.rings) {
      w.u(r.length);
      for (const [x, y] of r) { w.s(x - px); w.s(y - py); px = x; py = y; }
    }
  }
  return w.buf.slice(0, w.len);
}

export function decodeFar(bytes: Uint8Array): { frame: FarFrame; buildings: FarBuilding[] } {
  for (let i = 0; i < 4; i++) if (bytes[i] !== FAR_MAGIC.charCodeAt(i)) throw new Error('not a far-buildings file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(4, true);
  const frame = { west: dv.getFloat64(8, true), south: dv.getFloat64(16, true), kx: dv.getFloat64(24, true), ky: dv.getFloat64(32, true) };
  let pos = 40;
  const u = () => {
    let v = 0, m = 1, c: number;
    do { c = bytes[pos++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80);
    return v;
  };
  const s = () => { const v = u(); return v % 2 ? -(v + 1) / 2 : v / 2; };
  const buildings: FarBuilding[] = new Array(n);
  let px = 0, py = 0;
  for (let i = 0; i < n; i++) {
    const height = u() / 2, minHeight = u() / 2, nr = u();
    const rings: [number, number][][] = [];
    for (let r = 0; r < nr; r++) {
      const np = u();
      const ring: [number, number][] = new Array(np);
      for (let k = 0; k < np; k++) { px += s(); py += s(); ring[k] = [px, py]; }
      rings.push(ring);
    }
    buildings[i] = { height, minHeight, rings };
  }
  return { frame, buildings };
}

/** GeoJSON for a MapLibre source: Polygon features with render_height / render_min_height (as the OSM tiles) and a
 *  numeric id, so the detailed buildings' colour expressions work unchanged. Rings are closed and in lon/lat. */
export function farToGeoJSON(data: { frame: FarFrame; buildings: FarBuilding[] }) {
  const { west, south, kx, ky } = data.frame;
  const features = data.buildings.map((b, i) => ({
    type: 'Feature' as const,
    id: i * 10 + 1, // like OpenMapTiles (osm_id*10 + type), the colour variant hash drops the last digit
    // area: footprint m² (outer ring; x/y are metres), for the zoomed-out thinning filter in web/src/map/far-buildings.ts
    properties: { render_height: b.height, render_min_height: b.minHeight, area: Math.round(Math.abs(ringArea(b.rings[0] ?? []))) },
    geometry: {
      type: 'Polygon' as const,
      coordinates: b.rings.map((r) => {
        const out = r.map(([x, y]) => [+(west + x / kx).toFixed(6), +(south + y / ky).toFixed(6)]);
        out.push(out[0]);
        return out;
      }),
    },
  }));
  return { type: 'FeatureCollection' as const, features };
}

// ---------- geometry helpers (build time) ----------

/** Signed shoelace area (positive = counter-clockwise in a y-up frame). */
export function ringArea(r: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2;
}

/** Sutherland–Hodgman clip of a ring to an axis-aligned box (ring may be open or closed; result is open). */
export function clipRing(ring: readonly [number, number][], x0: number, y0: number, x1: number, y1: number): [number, number][] {
  let pts = ring.slice() as [number, number][];
  if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  const edges: [(p: [number, number]) => boolean, (a: [number, number], b: [number, number]) => [number, number]][] = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  for (const [inside, cut] of edges) {
    if (!pts.length) break;
    const out: [number, number][] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i];
      const ia = inside(a), ib = inside(b);
      if (ib) { if (!ia) out.push(cut(a, b)); out.push(b); } else if (ia) out.push(cut(a, b));
    }
    pts = out;
  }
  return pts;
}

/** Snap a ring to a `grid`-metre lattice, drop repeated and collinear points. Returns [] if it collapses. */
export function snapRing(ring: readonly [number, number][], grid: number): [number, number][] {
  const s: [number, number][] = [];
  for (const [x, y] of ring) {
    const p: [number, number] = [Math.round(x / grid) * grid, Math.round(y / grid) * grid];
    const q = s[s.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) s.push(p);
  }
  if (s.length > 1 && s[0][0] === s[s.length - 1][0] && s[0][1] === s[s.length - 1][1]) s.pop();
  // drop collinear points (and spikes) until stable
  let changed = true;
  while (changed && s.length >= 3) {
    changed = false;
    for (let i = 0; i < s.length && s.length >= 3; i++) {
      const a = s[(i + s.length - 1) % s.length], b = s[i], c = s[(i + 1) % s.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (cross === 0 || (a[0] === c[0] && a[1] === c[1])) { s.splice(i, 1); changed = true; i--; }
    }
  }
  return s.length >= 3 && ringArea(s) !== 0 ? s : [];
}

// ---------- minimal Mapbox Vector Tile decoder (only what we need: one layer, polygons, scalar properties) ----------
export interface MvtFeature { type: number; props: Record<string, string | number | boolean>; rings: [number, number][][] }

/** Features of one layer; `types` are the MVT geometry types kept (1 point, 2 line, 3 polygon). Lines and points come
 *  back as `rings` too (one entry per line part / point). */
export function decodeMvtLayer(buf: Uint8Array, layerName: string, types: number[] = [3]): { extent: number; features: MvtFeature[] } | null {
  let pos = 0;
  const varint = (): number => {
    let v = 0, m = 1, c: number;
    do { c = buf[pos++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80);
    return v;
  };
  const skip = (wt: number) => {
    if (wt === 0) varint();
    else if (wt === 1) pos += 8;
    else if (wt === 2) { const l = varint(); pos += l; }
    else if (wt === 5) pos += 4;
    else throw new Error(`mvt: wire type ${wt}`);
  };
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const td = new TextDecoder();
  while (pos < buf.length) {
    const tag = varint();
    if (tag >> 3 !== 3 || (tag & 7) !== 2) { skip(tag & 7); continue; }
    const len = varint(), end = pos + len;
    // layer
    let name = '', extent = 4096;
    const keys: string[] = [], values: (string | number | boolean)[] = [];
    const feats: [number, number][] = []; // [start, end] of feature messages
    while (pos < end) {
      const t = varint(), f = t >> 3, wt = t & 7;
      if (f === 1 && wt === 2) { const l = varint(); name = td.decode(buf.subarray(pos, pos + l)); pos += l; }
      else if (f === 2 && wt === 2) { const l = varint(); feats.push([pos, pos + l]); pos += l; }
      else if (f === 3 && wt === 2) { const l = varint(); keys.push(td.decode(buf.subarray(pos, pos + l))); pos += l; }
      else if (f === 4 && wt === 2) {
        const l = varint(), ve = pos + l;
        let v: string | number | boolean = '';
        while (pos < ve) {
          const vt = varint(), vf = vt >> 3;
          if (vf === 1) { const sl = varint(); v = td.decode(buf.subarray(pos, pos + sl)); pos += sl; }
          else if (vf === 2) { v = dv.getFloat32(pos, true); pos += 4; }
          else if (vf === 3) { v = dv.getFloat64(pos, true); pos += 8; }
          else if (vf === 4 || vf === 5) v = varint();
          else if (vf === 6) { const z = varint(); v = z % 2 ? -(z + 1) / 2 : z / 2; }
          else if (vf === 7) v = !!varint();
          else skip(vt & 7);
        }
        values.push(v);
      } else if (f === 5 && wt === 0) extent = varint();
      else skip(wt);
    }
    pos = end;
    if (name !== layerName) continue;
    const features: MvtFeature[] = [];
    for (const [fs, fe] of feats) {
      pos = fs;
      let type = 0;
      const props: Record<string, string | number | boolean> = {};
      let geom: number[] = [];
      while (pos < fe) {
        const t = varint(), f = t >> 3, wt = t & 7;
        if (f === 2 && wt === 2) { const l = varint(), ge = pos + l; while (pos < ge) { const k = varint(), v = varint(); props[keys[k]] = values[v]; } }
        else if (f === 3 && wt === 0) type = varint();
        else if (f === 4 && wt === 2) { const l = varint(), ge = pos + l; geom = []; while (pos < ge) geom.push(varint()); }
        else skip(wt);
      }
      if (!types.includes(type)) continue;
      const rings: [number, number][][] = [];
      let x = 0, y = 0, i = 0, ring: [number, number][] = [];
      while (i < geom.length) {
        const ci = geom[i++], cmd = ci & 7, cnt = ci >> 3;
        if (cmd === 7) { if (ring.length) rings.push(ring); ring = []; continue; }
        for (let k = 0; k < cnt; k++) {
          const dx = geom[i++], dy = geom[i++];
          x += dx % 2 ? -(dx + 1) / 2 : dx / 2;
          y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
          if (cmd === 1) { if (ring.length) rings.push(ring); ring = [[x, y]]; } else ring.push([x, y]);
        }
      }
      if (ring.length > (type === 3 ? 2 : 0)) rings.push(ring);
      features.push({ type, props, rings });
    }
    return { extent, features };
  }
  return null;
}
