// Christmas-tree geometry for the markets layer (city-markets.ts): a procedural low-poly conifer (trunk + four stacked
// cones), a gold star for the top and the fairy-light spiral round it. Everything is in unit space: z 0..1 is the
// tree's full height (star included), x/y in the same unit (east/north); SimpleMeshLayer's sizeScale turns it into
// metres. Colours and flat shading are baked into the vertex colours (layers run with material: false).

type V3 = [number, number, number];
type RGB = [number, number, number];

/** Tiers: [base radius, base z, apex z]; each tier's skirt overlaps the next one below. */
export const TIERS: [number, number, number][] = [
  [0.36, 0.09, 0.47],
  [0.29, 0.3, 0.66],
  [0.21, 0.5, 0.83],
  [0.13, 0.69, 0.95],
];
export const STAR_Z = 0.975; // star centre
const TRUNK_R = 0.05;
const TRUNK_TOP = 0.16;

const LIGHT_DIR = (() => { const v = [-0.45, -0.55, 0.7]; const l = Math.hypot(...v); return v.map((x) => x / l); })();

interface Mesh { positions: { value: Float32Array; size: 3 }; colors: { value: Float32Array; size: 3 } }

/** Triangles (a, b, c, colour) → flat-shaded mesh (shade = ambient + diffuse from a fixed sun, times `shading`). */
function build(tris: { p: V3[]; c: RGB[] }[], shading: number): Mesh {
  const pos: number[] = [], col: number[] = [];
  for (const { p: [a, b, c], c: cols } of tris) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    const d = Math.abs(n[0] * LIGHT_DIR[0] + n[1] * LIGHT_DIR[1] + n[2] * LIGHT_DIR[2]) / l;
    const g = 1 - shading + shading * d;
    [a, b, c].forEach((p, i) => { pos.push(...p); col.push(cols[i][0] * g, cols[i][1] * g, cols[i][2] * g); });
  }
  return { positions: { value: new Float32Array(pos), size: 3 }, colors: { value: new Float32Array(col), size: 3 } };
}

const at = (k: number, n: number, r: number, z: number, rot = 0): V3 => {
  const a = (k / n) * Math.PI * 2 + rot;
  return [Math.cos(a) * r, Math.sin(a) * r, z];
};
const c3 = (r: number, g: number, b: number): RGB => [r / 255, g / 255, b / 255];

/** The tree body: trunk + tiers (n sides). ~ (4 tiers × n × 2 + trunk) triangles. */
function treeMesh(n: number): Mesh {
  const t: { p: V3[]; c: RGB[] }[] = [];
  const bark = c3(92, 58, 34), barkTop = c3(70, 44, 26);
  for (let k = 0; k < 6; k++) {
    const a0 = at(k, 6, TRUNK_R, 0), a1 = at(k + 1, 6, TRUNK_R, 0), b0 = at(k, 6, TRUNK_R * 0.8, TRUNK_TOP), b1 = at(k + 1, 6, TRUNK_R * 0.8, TRUNK_TOP);
    t.push({ p: [a0, a1, b1], c: [bark, bark, barkTop] }, { p: [a0, b1, b0], c: [bark, barkTop, barkTop] });
  }
  const rim = c3(52, 132, 66), mid = c3(26, 96, 46), apexC = c3(18, 74, 36), under = c3(10, 40, 20);
  TIERS.forEach(([r, z0, z1], i) => {
    const rot = (i % 2) * (Math.PI / n);
    const apex: V3 = [0, 0, z1], centre: V3 = [0, 0, z0 + (z1 - z0) * 0.12];
    for (let k = 0; k < n; k++) {
      // each facet bends slightly at mid-height (a drooping-branch silhouette) and the rim zig-zags
      const p0 = at(k, n, r, z0, rot), p1 = at(k + 1, n, r, z0, rot);
      const m = at(k + 0.5, n, r * 0.62, z0 + (z1 - z0) * 0.42, rot);
      const tip = at(k + 0.5, n, r * 1.08, z0 - (z1 - z0) * 0.06, rot);
      t.push({ p: [p0, tip, m], c: [rim, rim, mid] });
      t.push({ p: [tip, p1, m], c: [rim, rim, mid] });
      t.push({ p: [p0, m, apex], c: [rim, mid, apexC] });
      t.push({ p: [m, p1, apex], c: [mid, rim, apexC] });
      t.push({ p: [p1, p0, centre], c: [under, under, under] }); // underside
    }
  });
  return build(t, 0.55);
}
export const TREE_MESH = treeMesh(9);
export const TREE_LO = treeMesh(6);

/** The star: two crossed, slightly thick five-pointed stars (so it reads from any bearing). Unlit gold. */
export const STAR_MESH = (() => {
  const t: { p: V3[]; c: RGB[] }[] = [];
  const R = 0.075, r = 0.03, th = 0.008;
  const gold = c3(255, 214, 92), core = c3(255, 248, 210);
  for (const plane of [0, 1]) {
    const P = (u: number, v: number, w: number): V3 => (plane ? [w, u, STAR_Z + v] : [u, w, STAR_Z + v]);
    for (let k = 0; k < 10; k++) {
      const a0 = Math.PI / 2 + (k / 10) * Math.PI * 2, a1 = Math.PI / 2 + ((k + 1) / 10) * Math.PI * 2;
      const r0 = k % 2 ? r : R, r1 = (k + 1) % 2 ? r : R;
      const q0 = [Math.cos(a0) * r0, Math.sin(a0) * r0], q1 = [Math.cos(a1) * r1, Math.sin(a1) * r1];
      for (const w of [th, -th]) {
        const front = w > 0;
        const tri: V3[] = [P(0, 0, w), P(q0[0], q0[1], w * 0.3), P(q1[0], q1[1], w * 0.3)];
        if (!front) tri.reverse();
        t.push({ p: tri, c: [core, gold, gold] });
      }
    }
  }
  return build(t, 0);
})();

/** Envelope radius of the tiers at height z (unit space). */
function envelope(z: number): number {
  let r = 0;
  for (const [tr, z0, z1] of TIERS) if (z >= z0 && z <= z1) r = Math.max(r, (tr * (z1 - z)) / (z1 - z0));
  return r;
}

/** Fairy-light colours: warm white, gold, red (and the odd warm white again so white dominates). */
export const LIGHT_COLORS: [number, number, number][] = [[255, 240, 200], [255, 190, 70], [255, 64, 48], [255, 228, 170]];
export const LIGHTS_PER_TREE = 54;
export const LIGHT_GROUPS = 3; // twinkle phases (one layer each, animated by opacity only)

/** Unit-space fairy lights for one tree: a 5-turn spiral hugging the tiers, phase-shifted by the market's seed. */
export function lightLayout(seed: number): { p: V3; c: number; g: number }[] {
  const out: { p: V3; c: number; g: number }[] = [];
  const turns = 5.2;
  for (let k = 0; k < LIGHTS_PER_TREE; k++) {
    const u = (k + 0.5) / LIGHTS_PER_TREE;
    const z = 0.13 + u * (0.91 - 0.13);
    const r = envelope(z) * 1.04 + 0.006;
    const a = u * turns * Math.PI * 2 + seed * Math.PI * 2;
    const ci = (k + Math.floor(seed * 7)) % LIGHT_COLORS.length;
    out.push({ p: [Math.cos(a) * r, Math.sin(a) * r, z], c: ci, g: (k * 7 + Math.floor(seed * 11)) % LIGHT_GROUPS });
  }
  return out;
}
