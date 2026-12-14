// A small triangle builder for the city's procedural miniatures (Christmas trees, Wall elements): flat-shaded triangles
// with a colour and a "kind" per vertex, in metres or unit space, y up (the engine's frame: x east, z south).
import * as THREE from 'three';

export type V3 = [number, number, number];
export type RGB = [number, number, number];
export const rgb = (r: number, g: number, b: number): RGB => [r / 255, g / 255, b / 255];

export class Mesh {
  p: number[] = []; n: number[] = []; c: number[] = []; k: number[] = [];
  /** one triangle, counter-clockwise seen from outside; `k` is free for the shader (paint patch, glow, ...) */
  tri(a: V3, b: V3, c: V3, col: RGB | [RGB, RGB, RGB], k = 0) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
    const cs = (Array.isArray(col[0]) ? col : [col, col, col]) as RGB[];
    [a, b, c].forEach((q, i) => { this.p.push(...q); this.n.push(n[0] / l, n[1] / l, n[2] / l); this.c.push(...cs[i]); this.k.push(k); });
    return this;
  }
  quad(a: V3, b: V3, c: V3, d: V3, col: RGB, k = 0) { return this.tri(a, b, c, col, k).tri(a, c, d, col, k); }
  /** axis-aligned box; `face(side)` gives each side's colour and kind (side: -x +x -y +y -z +z) */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, face: (s: string) => [RGB, number]) {
    const f = (s: string) => face(s);
    this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], ...f('+y'));
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], ...f('-y'));
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], ...f('+z'));
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], ...f('-z'));
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], ...f('-x'));
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], ...f('+x'));
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('col', new THREE.Float32BufferAttribute(this.c, 3)); g.setAttribute('kind', new THREE.Float32BufferAttribute(this.k, 1));
    g.computeBoundingSphere(); return g;
  }
}

/** A cheap hash of a string to 0..1 (stable seeds per market or piece). */
export const hash01 = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; };
/** Web-map zoom for metres per CSS pixel at Berlin's latitude (512 px tiles), to reuse the classic app's zoom rules. */
export const zoomOf = (mpp: number) => Math.log2(47_650 / Math.max(mpp, 1e-3));
export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
