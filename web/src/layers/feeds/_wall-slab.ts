// Geometry for the Wall pieces layer (wall-pieces.ts): the classic L-shaped Wall element of the "Grenzmauer 75"
// (Stützwandelement UL 12.41: 3.6 m tall, 1.2 m wide, a slab on an L-foot, capped by a round pipe), a short row of
// three of them (the marker for a piece seen from afar or a piece mapped as a point), graffiti-painted variants (for
// pieces OSM marks as murals, like the East Side Gallery) and a simple square watchtower (BT-6 style).
// Units are metres: x along the wall, y across it (the foot points to +y), z up. Colours and flat shading are baked
// into vertex colours (layers run with material: false), like the Christmas trees (_xmas-tree.ts).

type V3 = [number, number, number];
type RGB = [number, number, number];
interface Tri { p: V3[]; c: RGB }
export interface Mesh { positions: { value: Float32Array; size: 3 }; colors: { value: Float32Array; size: 3 } }

export const SLAB_H = 3.6; // height of a slab with its pipe (m)
export const SLAB_W = 1.2; // width of one element along the wall (m)
export const TOWER_H = 10.2;

const LIGHT = (() => { const v = [-0.45, -0.55, 0.7]; const l = Math.hypot(...v); return v.map((x) => x / l); })();
const c3 = (r: number, g: number, b: number): RGB => [r / 255, g / 255, b / 255];

function build(tris: Tri[], shading = 0.5): Mesh {
  const pos: number[] = [], col: number[] = [];
  for (const { p: [a, b, c], c: k } of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const d = Math.abs(n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / (Math.hypot(...n) || 1);
    const g = 1 - shading + shading * d;
    for (const q of [a, b, c]) { pos.push(...q); col.push(k[0] * g, k[1] * g, k[2] * g); }
  }
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}

/** Quad (a b c d, counter-clockwise seen from outside) → two triangles. */
const quad = (t: Tri[], a: V3, b: V3, c: V3, d: V3, k: RGB) => { t.push({ p: [a, b, c], c: k }, { p: [a, c, d], c: k }); };

/** Axis-aligned box; `face(side)` picks each side's colour (side: -x +x -y +y -z +z). */
function box(t: Tri[], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, face: (s: string) => RGB) {
  quad(t, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], face('+z'));
  quad(t, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], face('-z'));
  quad(t, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], face('-y'));
  quad(t, [x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], face('+y'));
  quad(t, [x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], face('-x'));
  quad(t, [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], face('+x'));
}

const CONCRETE = c3(206, 205, 199), CONCRETE_DARK = c3(160, 159, 154), PIPE = c3(226, 225, 219);
// spray-paint colours of the East Side Gallery and friends
const PAINT: RGB[] = [c3(232, 62, 62), c3(250, 196, 40), c3(46, 150, 226), c3(62, 186, 98), c3(236, 112, 196), c3(255, 140, 40), c3(126, 92, 214), c3(40, 200, 200), c3(250, 250, 245), c3(30, 30, 36)];

/** One element centred on x = ox. `paint` (variant seed) covers both faces with blocks of colour up to ~3 m. */
function slab(t: Tri[], ox: number, paint: number | null) {
  const x0 = ox - SLAB_W / 2 + 0.012, x1 = ox + SLAB_W / 2 - 0.012; // a hairline seam between elements
  const th = 0.1; // half thickness of the slab
  const zTop = SLAB_H - 0.32;
  // foot (L): 1.0 m deep to +y, 0.18 m thick; slab; pipe on top
  box(t, x0, x1, -th, 1.0, 0, 0.18, (s) => (s === '+z' ? CONCRETE : CONCRETE_DARK));
  if (paint == null) {
    box(t, x0, x1, -th, th, 0, zTop, (s) => (s === '+z' || s === '-z' ? CONCRETE_DARK : CONCRETE));
  } else {
    // painted faces: a 3 × 4 grid of colour patches per face, each a slightly different shade
    box(t, x0, x1, -th, th, 0, zTop, (s) => (s === '-y' || s === '+y' ? CONCRETE : CONCRETE_DARK));
    const cols = 3, rows = 4, zPaint = zTop - 0.15;
    for (const [y, flip] of [[-th - 0.004, false], [th + 0.004, true]] as [number, boolean][]) {
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
        const k = PAINT[(paint * 7 + i * 3 + j * 5 + (flip ? 4 : 0) + ((paint * (i + 1) * (j + 2)) % 5)) % PAINT.length];
        const xa = x0 + ((x1 - x0) * i) / cols, xb = x0 + ((x1 - x0) * (i + 1)) / cols;
        const za = 0.18 + ((zPaint - 0.18) * j) / rows, zb = 0.18 + ((zPaint - 0.18) * (j + 1)) / rows;
        if (flip) quad(t, [xb, y, za], [xa, y, za], [xa, y, zb], [xb, y, zb], k);
        else quad(t, [xa, y, za], [xb, y, za], [xb, y, zb], [xa, y, zb], k);
      }
    }
  }
  // the round cap pipe (Ø ~0.36 m), 8-sided, along x
  const r = 0.18, cz = zTop + r - 0.04, n = 8;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2;
    const p = (x: number, a: number): V3 => [x, Math.cos(a) * r, cz + Math.sin(a) * r];
    quad(t, p(x0, a0), p(x0, a1), p(x1, a1), p(x1, a0), PIPE);
    t.push({ p: [[x0, 0, cz], p(x0, a1), p(x0, a0)], c: PIPE }, { p: [[x1, 0, cz], p(x1, a0), p(x1, a1)], c: PIPE });
  }
}

/** One element (pieces drawn along their real line). */
export const SLAB = build((() => { const t: Tri[] = []; slab(t, 0, null); return t; })());
/** Painted variants of one element. */
export const MURAL_VARIANTS = 4;
export const SLAB_MURAL: Mesh[] = Array.from({ length: MURAL_VARIANTS }, (_, v) => build((() => { const t: Tri[] = []; slab(t, 0, v + 1); return t; })()));
/** A row of three elements: the marker for a piece seen from afar, and for pieces mapped as a single point. */
export const ROW = build((() => { const t: Tri[] = []; for (const o of [-1, 0, 1]) slab(t, o * SLAB_W, null); return t; })());
export const ROW_MURAL = build((() => { const t: Tri[] = []; [-1, 0, 1].forEach((o, i) => slab(t, o * SLAB_W, i + 1)); return t; })());

/** A square watchtower: shaft, observation cab with a dark window band, flat roof with a lamp. */
export const TOWER = build((() => {
  const t: Tri[] = [];
  const win = c3(40, 46, 58), lamp = c3(255, 236, 170);
  box(t, -1.1, 1.1, -1.1, 1.1, 0, 7.4, (s) => (s === '+z' ? CONCRETE_DARK : CONCRETE));
  box(t, -1.7, 1.7, -1.7, 1.7, 7.4, 7.9, () => CONCRETE_DARK);
  box(t, -1.7, 1.7, -1.7, 1.7, 7.9, 9.2, () => win);
  box(t, -1.8, 1.8, -1.8, 1.8, 9.2, 9.6, () => CONCRETE);
  box(t, -0.25, 0.25, -0.25, 0.25, 9.6, TOWER_H, () => lamp);
  return t;
})(), 0.45);
