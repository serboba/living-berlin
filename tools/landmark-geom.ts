// Landmarks in 3D: geometry kernel for tools/build-landmarks3d.ts. Pure functions, no I/O.
//
// Turns OpenStreetMap "Simple 3D buildings" parts (footprint + height/min_height + roof:shape/roof:height/
// roof:orientation/roof:direction) into triangle meshes, in local metres (x east, y north, z up):
//  - walls: vertical quads from min_height to the roof line (which follows pitched roofs, so gable ends close);
//  - flat roofs: earcut caps (with courtyards);
//  - radial roofs (dome, onion, cone, pyramidal) and building:shape=sphere: profiles revolved around the footprint's
//    centre and fitted to the footprint (every footprint vertex is scaled toward the centre); near-circular
//    footprints are resampled to a 32-gon so domes are round;
//  - oriented roofs (gabled, hipped, half-hipped, side_hipped, mansard, gambrel, round, saltbox, crosspitched,
//    skillion): a height field f(u, v) on the footprint's minimum-area rectangle (u along the ridge), piecewise
//    linear between "kink" lines. The footprint is cut along those lines (Sutherland–Hodgman against each convex
//    cell), each piece triangulated with earcut and lifted — exact straight-skeleton roofs for rectangles, a close
//    approximation for other shapes — and the walls are split at the same lines so they meet the roof.

export type V2 = [number, number];
export type V3 = [number, number, number];
export type Ring = V2[]; // open ring (last point ≠ first)
export type Earcut = (data: ArrayLike<number>, holes?: number[], dim?: number) => number[];

export interface Style { rgb: [number, number, number]; mat: number }

// ---------------------------------------------------------------- 2D helpers
export function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2; // > 0: counter-clockwise
}

export function cleanRing(r: Ring, eps = 0.05): Ring {
  const out: Ring = [];
  for (const p of r) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > eps) out.push([p[0], p[1]]);
  }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= eps) out.pop();
  return out;
}

export function orient(r: Ring, ccw: boolean): Ring {
  return (ringArea(r) > 0) === ccw ? r : [...r].reverse();
}

/** Area centroid (falls back to the vertex mean for degenerate rings). */
export function centroid(r: Ring): V2 {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [r.reduce((s, p) => s + p[0], 0) / r.length, r.reduce((s, p) => s + p[1], 0) / r.length];
  return [cx / (3 * a), cy / (3 * a)];
}

export function convexHull(pts: V2[]): Ring {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], hi: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
  return [...lo.slice(0, -1), ...hi.slice(0, -1)];
}

export interface Obb { c: V2; a: V2; b: V2; hu: number; hv: number }

/** Minimum-area enclosing rectangle (rotating the hull's edges); `a` along the longer side. */
export function minAreaRect(r: Ring): Obb {
  const h = convexHull(r);
  let best: Obb | null = null, bestArea = Infinity;
  for (let i = 0; i < h.length; i++) {
    const p = h[i], q = h[(i + 1) % h.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (l < 1e-6) continue;
    const a: V2 = [(q[0] - p[0]) / l, (q[1] - p[1]) / l], b: V2 = [-a[1], a[0]];
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const s of h) { const u = s[0] * a[0] + s[1] * a[1], v = s[0] * b[0] + s[1] * b[1]; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (area < bestArea - 1e-9) {
      bestArea = area;
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      const c: V2 = [a[0] * cu + b[0] * cv, a[1] * cu + b[1] * cv];
      best = (u1 - u0) >= (v1 - v0) ? { c, a, b, hu: (u1 - u0) / 2, hv: (v1 - v0) / 2 } : { c, a: b, b: [-b[0], -b[1]] as V2, hu: (v1 - v0) / 2, hv: (u1 - u0) / 2 };
    }
  }
  return best ?? { c: centroid(r), a: [1, 0], b: [0, 1], hu: 0.5, hv: 0.5 };
}

/** Is the ring star-shaped around c (every edge seen counter-clockwise from c)? */
export function starShaped(r: Ring, c: V2): boolean {
  const ccw = orient(r, true);
  for (let i = 0; i < ccw.length; i++) {
    const p = ccw[i], q = ccw[(i + 1) % ccw.length];
    if ((p[0] - c[0]) * (q[1] - c[1]) - (p[1] - c[1]) * (q[0] - c[0]) <= 1e-9) return false;
  }
  return true;
}

/** A near-circular footprint (all vertices within ±12 % of the mean radius) → a regular n-gon of the mean radius. */
export function roundOff(r: Ring, c: V2, n = 32): Ring {
  if (r.length < 6) return r;
  const rs = r.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]));
  const m = rs.reduce((a, b) => a + b, 0) / rs.length;
  if (rs.some((x) => Math.abs(x - m) > 0.12 * m)) return r;
  return Array.from({ length: n }, (_, i) => [c[0] + m * Math.cos((2 * Math.PI * i) / n), c[1] + m * Math.sin((2 * Math.PI * i) / n)] as V2);
}

export function meanRadius(r: Ring, c: V2): number {
  return r.reduce((a, p) => a + Math.hypot(p[0] - c[0], p[1] - c[1]), 0) / r.length;
}

/** A line n·p = d (n need not be unit). */
export interface Line { n: V2; d: number }

/** Clip a ring to the half-plane n·p ≤ d (Sutherland–Hodgman). */
export function clipHalf(r: Ring, l: Line): Ring {
  const out: Ring = [];
  const f = (p: V2) => l.n[0] * p[0] + l.n[1] * p[1] - l.d;
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length];
    const fp = f(p), fq = f(q);
    if (fp <= 0) out.push(p);
    if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) { const t = fp / (fp - fq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out;
}

/** Split convex cells by a line into the two sides (empty pieces dropped). */
export function splitCells(cells: Ring[], l: Line): Ring[] {
  const out: Ring[] = [];
  for (const c of cells) {
    const a = cleanRing(clipHalf(c, l), 1e-6), b = cleanRing(clipHalf(c, { n: [-l.n[0], -l.n[1]], d: -l.d }), 1e-6);
    if (a.length >= 3 && Math.abs(ringArea(a)) > 1e-6) out.push(a);
    if (b.length >= 3 && Math.abs(ringArea(b)) > 1e-6) out.push(b);
  }
  return out;
}

/** Clip a ring to a convex cell (counter-clockwise). */
export function clipToCell(r: Ring, cell: Ring): Ring {
  let out = r;
  for (let i = 0; i < cell.length && out.length; i++) {
    const p = cell[i], q = cell[(i + 1) % cell.length];
    // inside = left of p→q: (q−p)×(x−p) ≥ 0  ⇔  n·x ≤ d with n = (qy−py, px−qx)
    const n: V2 = [q[1] - p[1], p[0] - q[0]];
    out = clipHalf(out, { n, d: n[0] * p[0] + n[1] * p[1] });
  }
  return cleanRing(out, 1e-4);
}

// ---------------------------------------------------------------- mesh builder
export class MeshBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  private keys = new Map<string, number>();

  vertex(p: V3, n: V3, kind: number, s: Style): number {
    const q = [Math.round(p[0] * 64), Math.round(p[1] * 64), Math.round(p[2] * 64)];
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    const nq = [Math.round((n[0] / l) * 127), Math.round((n[1] / l) * 127), Math.round((n[2] / l) * 127)];
    const k = `${q[0]},${q[1]},${q[2]},${nq[0]},${nq[1]},${nq[2]},${kind},${s.rgb[0]},${s.rgb[1]},${s.rgb[2]},${s.mat}`;
    let v = this.keys.get(k);
    if (v === undefined) {
      v = this.pos.length / 3;
      this.keys.set(k, v);
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(nq[0], nq[1], nq[2], kind);
      this.col.push(s.rgb[0], s.rgb[1], s.rgb[2], s.mat);
    }
    return v;
  }

  /** A triangle with a flat normal; wound counter-clockwise around `want` (the side it should face). */
  tri(a: V3, b: V3, c: V3, want: V3 | 'up', kind: number, s: Style) {
    let n = cross3(sub3(b, a), sub3(c, a));
    const area = Math.hypot(n[0], n[1], n[2]);
    if (area < 1e-6) return;
    const w = want === 'up' ? [0, 0, 1] : want;
    if (n[0] * w[0] + n[1] * w[1] + n[2] * w[2] < 0) { [b, c] = [c, b]; n = [-n[0], -n[1], -n[2]]; }
    this.idx.push(this.vertex(a, n, kind, s), this.vertex(b, n, kind, s), this.vertex(c, n, kind, s));
  }

  /** A triangle with per-vertex normals (smooth shading); wound to face the mean normal. */
  triN(a: V3, b: V3, c: V3, na: V3, nb: V3, nc: V3, kind: number, s: Style) {
    const n = cross3(sub3(b, a), sub3(c, a));
    if (Math.hypot(n[0], n[1], n[2]) < 1e-6) return;
    const m = [na[0] + nb[0] + nc[0], na[1] + nb[1] + nc[1], na[2] + nb[2] + nc[2]];
    if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0) { [b, c] = [c, b]; [nb, nc] = [nc, nb]; }
    this.idx.push(this.vertex(a, na, kind, s), this.vertex(b, nb, kind, s), this.vertex(c, nc, kind, s));
  }

  get triangles() { return this.idx.length / 3; }
  get top() { let t = 0; for (let i = 2; i < this.pos.length; i += 3) t = Math.max(t, this.pos[i]); return t; }
}

export const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm3 = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------------------------------------------------------------- walls
/**
 * Walls of all rings from zBot up to top(x, y). Outer rings counter-clockwise, holes clockwise (normals face out of
 * the solid). Edges are split where they cross `lines`, so the top follows a piecewise-linear roof exactly. Vertices
 * where the outline turns by less than 30° get averaged normals (round towers look round).
 */
export function walls(mb: MeshBuilder, rings: Ring[], zBot: number, top: (p: V2) => number, lines: Line[], s: Style) {
  for (const r of rings) {
    const n = r.length;
    if (n < 2) continue;
    const en: V2[] = [];
    for (let i = 0; i < n; i++) {
      const p = r[i], q = r[(i + 1) % n];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      en.push([(q[1] - p[1]) / l, -(q[0] - p[0]) / l]);
    }
    const vn = (a: V2, b: V2): V2 => (a[0] * b[0] + a[1] * b[1] > Math.cos((30 * Math.PI) / 180) ? [a[0] + b[0], a[1] + b[1]] : a);
    for (let i = 0; i < n; i++) {
      const p = r[i], q = r[(i + 1) % n];
      const n0 = vn(en[i], en[(i + n - 1) % n]), n1 = vn(en[i], en[(i + 1) % n]);
      const ts = [0, 1];
      for (const l of lines) {
        const fp = l.n[0] * p[0] + l.n[1] * p[1] - l.d, fq = l.n[0] * q[0] + l.n[1] * q[1] - l.d;
        if ((fp < 0 && fq > 0) || (fp > 0 && fq < 0)) ts.push(fp / (fp - fq));
      }
      ts.sort((a, b) => a - b);
      for (let k = 0; k + 1 < ts.length; k++) {
        const t0 = ts[k], t1 = ts[k + 1];
        if (t1 - t0 < 1e-6) continue;
        const a: V2 = [p[0] + (q[0] - p[0]) * t0, p[1] + (q[1] - p[1]) * t0];
        const b: V2 = [p[0] + (q[0] - p[0]) * t1, p[1] + (q[1] - p[1]) * t1];
        const za = top(a), zb = top(b);
        if (za <= zBot + 1e-3 && zb <= zBot + 1e-3) continue;
        const na: V3 = [n0[0] + (n1[0] - n0[0]) * t0, n0[1] + (n1[1] - n0[1]) * t0, 0];
        const nb: V3 = [n0[0] + (n1[0] - n0[0]) * t1, n0[1] + (n1[1] - n0[1]) * t1, 0];
        const A: V3 = [a[0], a[1], zBot], B: V3 = [b[0], b[1], zBot], C: V3 = [b[0], b[1], Math.max(zb, zBot)], D: V3 = [a[0], a[1], Math.max(za, zBot)];
        mb.triN(A, B, C, na, nb, nb, 0, s);
        mb.triN(A, C, D, na, nb, na, 0, s);
      }
    }
  }
}

/** Earcut a planar polygon (outer + holes, xy) and emit it at height z(x, y), facing up (or down). */
export function cap(mb: MeshBuilder, earcut: Earcut, rings: Ring[], z: (p: V2) => number, s: Style, down = false, kind = 1) {
  const flat: number[] = [], holes: number[] = [], pts: V2[] = [];
  for (const r of rings) {
    if (r.length < 3) continue;
    if (pts.length) holes.push(pts.length);
    for (const p of r) { flat.push(p[0], p[1]); pts.push(p); }
  }
  if (pts.length < 3) return;
  const t = earcut(flat, holes, 2);
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [pts[t[i]], pts[t[i + 1]], pts[t[i + 2]]];
    mb.tri([a[0], a[1], z(a)], [b[0], b[1], z(b)], [c[0], c[1], z(c)], down ? [0, 0, -1] : 'up', kind, s);
  }
}

// ---------------------------------------------------------------- radial roofs (dome, onion, cone, pyramid, sphere)
/** Profiles as [scale toward the centre (1 = footprint, 0 = axis), height fraction (0 = eave, 1 = top)]. */
export const PROFILES: Record<string, [number, number][]> = {
  dome: Array.from({ length: 13 }, (_, i) => { const a = (i / 12) * (Math.PI / 2); return [Math.cos(a), Math.sin(a)] as [number, number]; }),
  // onion: bulges out past the drum, then draws in to a point (Neue Synagoge, church helmets)
  onion: [[1, 0], [1.12, 0.1], [1.2, 0.22], [1.18, 0.34], [1.05, 0.46], [0.84, 0.58], [0.58, 0.7], [0.34, 0.8], [0.16, 0.9], [0.06, 0.96], [0, 1]],
  cone: [[1, 0], [0, 1]],
  pyramidal: [[1, 0], [0, 1]],
  sphere: Array.from({ length: 17 }, (_, i) => { const a = -Math.PI / 2 + (i / 16) * Math.PI; return [Math.cos(a), (Math.sin(a) + 1) / 2] as [number, number]; }),
};

/**
 * Revolve a profile around c, fitted to the footprint ring: ring k is the footprint scaled by s_k toward c, at
 * z0 + z_k·h. Smooth normals (finite differences on the grid) unless `faceted` (pyramids: flat facets).
 */
export function radial(mb: MeshBuilder, ring: Ring, c: V2, z0: number, h: number, profile: [number, number][], s: Style, faceted = false) {
  const r = orient(ring, true);
  const n = r.length, K = profile.length;
  const P = (k: number, i: number): V3 => {
    const [sc, zf] = profile[k];
    const v = r[((i % n) + n) % n];
    return [c[0] + (v[0] - c[0]) * sc, c[1] + (v[1] - c[1]) * sc, z0 + zf * h];
  };
  const N = (k: number, i: number): V3 => {
    if (profile[k][0] < 1e-6) return [0, 0, profile[k][1] > 0.5 ? 1 : -1];
    const tu = sub3(P(k, i + 1), P(k, i - 1));
    const tv = sub3(P(Math.min(K - 1, k + 1), i), P(Math.max(0, k - 1), i));
    let nn = cross3(tu, tv);
    // outward: away from the axis
    const p = P(k, i);
    if (nn[0] * (p[0] - c[0]) + nn[1] * (p[1] - c[1]) < 0) nn = [-nn[0], -nn[1], -nn[2]];
    return norm3(nn);
  };
  for (let k = 0; k + 1 < K; k++) {
    for (let i = 0; i < n; i++) {
      const a = P(k, i), b = P(k, i + 1), cc = P(k + 1, i + 1), d = P(k + 1, i);
      if (faceted) {
        const mid: V2 = [(a[0] + b[0]) / 2 - c[0], (a[1] + b[1]) / 2 - c[1]];
        const want: V3 = [mid[0], mid[1], Math.max(0.05, Math.hypot(mid[0], mid[1]) * 0.2)];
        mb.tri(a, b, cc, want, 1, s);
        mb.tri(a, cc, d, want, 1, s);
      } else {
        const na = N(k, i), nb = N(k, i + 1), nc = N(k + 1, i + 1), nd = N(k + 1, i);
        mb.triN(a, b, cc, na, nb, nc, 1, s);
        mb.triN(a, cc, d, na, nc, nd, 1, s);
      }
    }
  }
}

/** A lathe around c from a [z, radius] profile (towers documented by their dimensions, e.g. Fernsehturm). */
export function lathe(mb: MeshBuilder, c: V2, profile: [number, number][], s: Style, seg = 32) {
  // radial() scales the footprint toward c: a unit circle scaled by the radius
  const ring: Ring = Array.from({ length: seg }, (_, i) => [c[0] + Math.cos((2 * Math.PI * i) / seg), c[1] + Math.sin((2 * Math.PI * i) / seg)]);
  radial(mb, ring, c, 0, 1, profile.map(([z, r]) => [r, z] as [number, number]), s);
}

// ---------------------------------------------------------------- oriented roofs (height fields on the OBB)
export interface RoofField { f: (u: number, v: number) => number; lines: Line[] }

/** Height fraction f(u, v) ∈ [0, 1] and its kink lines, in OBB coordinates (u along the ridge, half sizes hu ≥ hv). */
export function roofField(shape: string, hu: number, hv: number): RoofField | null {
  const L = (nu: number, nv: number, d: number): Line => ({ n: [nu, nv], d });
  const cl = (x: number) => Math.max(0, Math.min(1, x));
  const e = hu - hv; // ridge half length of a hipped roof
  const hipLines = [L(0, 1, 0), L(1, -1, e), L(1, 1, e), L(-1, -1, e), L(-1, 1, e)];
  switch (shape) {
    case 'gabled': case 'double_saltbox':
      return { f: (_u, v) => cl(1 - Math.abs(v) / hv), lines: [L(0, 1, 0)] };
    case 'hipped': case 'half-hipped': case 'side_hipped': case 'quadruple_saltbox': case 'pyramidal':
      return { f: (u, v) => cl(Math.min(1 - Math.abs(v) / hv, (hu - Math.abs(u)) / hv)), lines: hipLines };
    case 'mansard': {
      const g = (d: number) => (d < 0.25 ? d * (0.7 / 0.25) : 0.7 + (d - 0.25) * (0.3 / 0.75));
      return { f: (u, v) => cl(g(cl(Math.min(1 - Math.abs(v) / hv, (hu - Math.abs(u)) / hv)))), lines: [...hipLines, L(0, 1, 0.75 * hv), L(0, -1, 0.75 * hv), L(1, 0, hu - 0.25 * hv), L(-1, 0, hu - 0.25 * hv)] };
    }
    case 'gambrel': {
      const g = (t: number) => (t < 0.5 ? 1 - 0.6 * t : 1.4 * (1 - t));
      return { f: (_u, v) => cl(g(Math.abs(v) / hv)), lines: [L(0, 1, 0), L(0, 1, 0.5 * hv), L(0, -1, 0.5 * hv)] };
    }
    case 'round': {
      const lines = Array.from({ length: 11 }, (_, k) => L(0, 1, hv * Math.cos(((k + 1) * Math.PI) / 12)));
      return { f: (_u, v) => Math.sqrt(cl(1 - (v / hv) ** 2)), lines };
    }
    case 'saltbox': {
      const p = 0.3 * hv;
      return { f: (_u, v) => cl(v < p ? (v + hv) / (p + hv) : (hv - v) / (hv - p)), lines: [L(0, 1, p)] };
    }
    case 'crosspitched':
      return { f: (u, v) => cl(Math.max(1 - Math.abs(v) / hv, 1 - Math.abs(u) / hu)), lines: [L(0, 1, 0), L(1, 0, 0), L(hv, -hu, 0), L(hv, hu, 0)] };
    default:
      return null;
  }
}

/**
 * An oriented roof over rings (outer CCW + holes CW) from zEave rising by h: the footprint is cut along the field's
 * kink lines, lifted, and the walls (from zBot) follow it. Returns false if the shape is unknown.
 */
export function orientedRoof(mb: MeshBuilder, earcut: Earcut, rings: Ring[], zBot: number, zEave: number, h: number, shape: string, across: boolean, wall: Style, roof: Style): boolean {
  let o = minAreaRect(rings[0]);
  if (across) o = { c: o.c, a: o.b, b: [-o.a[0], -o.a[1]], hu: o.hv, hv: o.hu };
  const field = roofField(shape, o.hu, o.hv);
  if (!field) return false;
  const toUV = (p: V2): V2 => { const x = p[0] - o.c[0], y = p[1] - o.c[1]; return [x * o.a[0] + y * o.a[1], x * o.b[0] + y * o.b[1]]; };
  const fromUV = (q: V2): V2 => [o.c[0] + q[0] * o.a[0] + q[1] * o.b[0], o.c[1] + q[0] * o.a[1] + q[1] * o.b[1]];
  const zAt = (p: V2) => { const [u, v] = toUV(p); return zEave + h * field.f(u, v); };
  // kink lines in xy: nu·u + nv·v = d  →  (nu·a + nv·b)·(p − c) = d
  const xyLines: Line[] = field.lines.map((l) => {
    const n: V2 = [l.n[0] * o.a[0] + l.n[1] * o.b[0], l.n[0] * o.a[1] + l.n[1] * o.b[1]];
    return { n, d: l.d + n[0] * o.c[0] + n[1] * o.c[1] };
  });
  const m = 1;
  let cells: Ring[] = [[[-o.hu - m, -o.hv - m], [o.hu + m, -o.hv - m], [o.hu + m, o.hv + m], [-o.hu - m, o.hv + m]].map((q) => fromUV(q as V2))];
  for (const l of xyLines) cells = splitCells(cells, l);
  for (const cell of cells) {
    const cc = orient(cell, true);
    const parts = rings.map((r) => clipToCell(r, cc));
    if (parts[0].length < 3 || Math.abs(ringArea(parts[0])) < 1e-4) continue;
    cap(mb, earcut, [parts[0], ...parts.slice(1).filter((p) => p.length >= 3 && Math.abs(ringArea(p)) > 1e-4)], zAt, roof);
  }
  walls(mb, rings, zBot, zAt, xyLines, wall);
  return true;
}

/** Skillion: one plane falling toward `downDeg` (compass, clockwise from north). */
export function skillion(mb: MeshBuilder, earcut: Earcut, rings: Ring[], zBot: number, zEave: number, h: number, downDeg: number, wall: Style, roof: Style) {
  const d: V2 = [Math.sin((downDeg * Math.PI) / 180), Math.cos((downDeg * Math.PI) / 180)];
  const s = rings[0].map((p) => p[0] * d[0] + p[1] * d[1]);
  const s0 = Math.min(...s), s1 = Math.max(...s);
  const zAt = (p: V2) => zEave + h * (s1 - (p[0] * d[0] + p[1] * d[1])) / Math.max(1e-6, s1 - s0);
  cap(mb, earcut, rings, zAt, roof);
  walls(mb, rings, zBot, zAt, [], wall);
}

/** Compass direction from OSM (degrees or N/NNE/…). */
export function parseDirection(v: string | undefined): number | null {
  if (!v) return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const i = pts.indexOf(v.trim().toUpperCase());
  return i >= 0 ? i * 22.5 : null;
}
