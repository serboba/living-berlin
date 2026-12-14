// The Berlin Wall in 3D (the classic app's wall.ts, wall-pieces.ts and _wall-slab.ts, rebuilt in Three.js).
//
// Course of 1989 ("where it stood"): a translucent warm-white curtain along the border wall with a signal-rose top
// edge that glows through the bloom at night, its height EXAGGERATED so it reads at city scale (×8 ≈ 29 m up to zoom
// 12.5, easing to the real 3.6 m at zoom 17), over a soft rose band on the ground that shows through the city from afar.
// The inner wall is a fainter line, the political border where it left the wall (rivers, mostly) a dashed one.
//
// Surviving pieces ("real and still there"): 3D models of the Wall's L-shaped concrete elements (Grenzmauer 75: 3.6 m,
// 1.2 m wide, a slab on an L-foot capped by a round pipe), graffiti-painted where OSM marks the piece as murals (the
// East Side Gallery), and a square watchtower. From far away (below zoom 15) each piece is a row of three elements
// (or a tower) scaled up to stay ~30–50 px tall, like the Christmas trees; closer in the elements stand along the
// piece's real OSM line, 1.2 m apart, height exaggerated ×8 at zoom 15 down to the real 3.6 m at zoom 18.5.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { toX, toZ } from '../../../../shared/geo.ts';
import { U } from '../../engine/env.ts';
import type { Engine } from '../../engine/engine.ts';
import { Mesh, hash01, rgb, smooth, zoomOf, type RGB } from './mesh.ts';
import { miniDepth, miniMat } from './shade.ts';
import type { WallData, WallPiece } from './types.ts';

export const SLAB_H = 3.6, SLAB_W = 1.2, TOWER_H = 10.2;
const CONCRETE = rgb(206, 205, 199), DARK = rgb(160, 159, 154), PIPE = rgb(226, 225, 219);
/** Height exaggeration of the course by zoom: ×8 up to z12.5, real from z17. */
export const courseLift = (z: number) => Math.max(1, Math.pow(8, 1 - Math.max(0, Math.min(1, (z - 12.5) / 4.5))));
/** Height exaggeration of the pieces close in: ×8 at z15, real from z18.5. */
const pieceLift = (z: number) => Math.max(1, Math.pow(8, 1 - Math.max(0, Math.min(1, (z - 15) / 3.5))));

/** One element centred on x = ox, along x; the foot points to +z. Kind 2+n on painted faces (n: patch 0..11, per face side). */
function slab(m: Mesh, ox: number, painted: boolean) {
  const x0 = ox - SLAB_W / 2 + 0.012, x1 = ox + SLAB_W / 2 - 0.012, th = 0.1, top = SLAB_H - 0.32;
  m.box(x0, x1, 0, 0.18, -th, 1.0, (s) => [s === '+y' ? CONCRETE : DARK, 0]);
  m.box(x0, x1, 0, top, -th, th, (s) => [s === '+y' || s === '-y' ? DARK : CONCRETE, 0]);
  if (painted) for (const [z, side] of [[-th - 0.004, 0], [th + 0.004, 1]] as [number, number][]) for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) {
    const xa = x0 + ((x1 - x0) * i) / 3, xb = x0 + ((x1 - x0) * (i + 1)) / 3, ya = 0.18 + ((top - 0.33) * j) / 4, yb = 0.18 + ((top - 0.33) * (j + 1)) / 4, k = 2 + side * 12 + i * 4 + j;
    if (side) m.quad([xa, ya, z], [xb, ya, z], [xb, yb, z], [xa, yb, z], CONCRETE, k); else m.quad([xb, ya, z], [xa, ya, z], [xa, yb, z], [xb, yb, z], CONCRETE, k);
  }
  const r = 0.18, cy = top + r - 0.04, n = 8;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2, a1 = ((k + 1) / n) * Math.PI * 2, p = (x: number, a: number): [number, number, number] => [x, cy + Math.sin(a) * r, Math.cos(a) * r];
    m.quad(p(x0, a0), p(x1, a0), p(x1, a1), p(x0, a1), PIPE); m.tri([x0, cy, 0], p(x0, a1), p(x0, a0), PIPE).tri([x1, cy, 0], p(x1, a0), p(x1, a1), PIPE);
  }
}
const SLAB = (() => { const m = new Mesh(); slab(m, 0, true); return m.build(); })();
const ROW = (() => { const m = new Mesh(); for (const o of [-1, 0, 1]) slab(m, o * SLAB_W, true); return m.build(); })();
const TOWER = (() => {
  const m = new Mesh(), win = rgb(40, 46, 58), lamp = rgb(255, 236, 170) as RGB;
  m.box(-1.1, 1.1, 0, 7.4, -1.1, 1.1, (s) => [s === '+y' ? DARK : CONCRETE, 0]).box(-1.7, 1.7, 7.4, 7.9, -1.7, 1.7, () => [DARK, 0]).box(-1.7, 1.7, 7.9, 9.2, -1.7, 1.7, () => [win, 1]).box(-1.8, 1.8, 9.2, 9.6, -1.8, 1.8, () => [CONCRETE, 0]).box(-0.25, 0.25, 9.6, TOWER_H, -0.25, 0.25, () => [lamp, 30]);
  return m.build();
})();

// painted patches: kind 2..25 picks a spray-paint colour from the instance's seed (vI.x) where the instance is painted (vI.w)
const EMIT = /* glsl */ `
  float L=uLamps;
  if(vK>1.5&&vI.w>.5){ float h=fract(sin(vK*12.9898+vI.x*78.233)*43758.5453); vec3 P[10]; P[0]=vec3(.91,.24,.24);P[1]=vec3(.98,.77,.16);P[2]=vec3(.18,.59,.89);P[3]=vec3(.24,.73,.38);P[4]=vec3(.93,.44,.77);P[5]=vec3(1.,.55,.16);P[6]=vec3(.49,.36,.84);P[7]=vec3(.16,.78,.78);P[8]=vec3(.98,.98,.96);P[9]=vec3(.12,.12,.14);
    int i=int(h*9.99); vec3 a=P[0]; for(int k=0;k<10;k++) if(k==i) a=P[k]; alb=a; c=lit(alb,N,vW,mix(.75,1.,N.y*.5+.5)); }
  if(vK>.5&&vK<1.5) c+=vec3(.9,.75,.45)*L*1.2;
  if(vK>29.) c=vec3(1.,.92,.66)*(.6+L*7.);
  c+=alb*vec3(.55,.66,.85)*L*.22;`;

export class Wall3D {
  group = new THREE.Group(); course = new THREE.Group(); pieces = new THREE.Group();
  private curtain: THREE.Mesh; private top: THREE.Group = new THREE.Group(); private band: LineSegments2[] = []; private topLines: LineSegments2[] = [];
  private slabs: THREE.InstancedMesh; private rows: THREE.InstancedMesh; private towers: THREE.InstancedMesh;
  private list: WallPiece[] = []; private mode: 'far' | 'near' | '' = ''; private key = ''; selected: string | null = null; private anchors: { id: string; x: number; y: number; z: number; tower: boolean }[] = [];
  private curtainMat: THREE.ShaderMaterial;
  constructor(private en: Engine) {
    this.curtainMat = new THREE.ShaderMaterial({ uniforms: { ...U, uH: { value: 29 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'attribute float v; uniform float uH; varying float vV; varying vec3 vW; void main(){ vV=v; vec4 w=modelMatrix*vec4(position+vec3(0.,v*uH,0.),1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform float uLamps,uNight; varying float vV; varying vec3 vW; void main(){ vec3 body=mix(vec3(.96,.93,.89),vec3(.55,.5,.48),uNight*.6); float edge=smoothstep(.86,1.,vV); vec3 rose=vec3(1.,.36,.7); vec3 c=mix(body*(.7+.3*vV),rose*(1.2+uLamps*4.),edge); float a=mix(.42+.25*vV,.95,edge)*(1.-uNight*.25); gl_FragColor=vec4(c,a); }' });
    this.curtain = new THREE.Mesh(new THREE.BufferGeometry(), this.curtainMat); this.curtain.frustumCulled = false; this.curtain.renderOrder = 30;
    this.course.add(this.curtain, this.top); this.top.matrixAutoUpdate = true;
    const mk = (g: THREE.BufferGeometry) => { const m = new THREE.InstancedMesh(g, miniMat(EMIT), 16); m.geometry.setAttribute('iInfo', new THREE.InstancedBufferAttribute(new Float32Array(16 * 4), 4)); m.userData.depth = miniDepth(); m.frustumCulled = false; m.count = 0; m.renderOrder = 10; return m; };
    this.slabs = mk(SLAB); this.rows = mk(ROW); this.towers = mk(TOWER); this.pieces.add(this.slabs, this.rows, this.towers);
    this.group.add(this.course, this.pieces); en.scene.add(this.group);
  }

  /** Grow an instanced mesh to hold n (its attributes are re-made). */
  private fit(m: THREE.InstancedMesh, n: number): THREE.InstancedMesh {
    if (n <= m.instanceMatrix.count) return m;
    const cap = Math.ceil(n * 1.25), g = m.geometry.clone(); g.setAttribute('iInfo', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4));
    const nm = new THREE.InstancedMesh(g, m.material, cap); nm.userData.depth = m.userData.depth; nm.frustumCulled = false; nm.count = 0; nm.renderOrder = m.renderOrder;
    this.pieces.remove(m); m.dispose(); this.pieces.add(nm); const i = this.en.casters.indexOf(m); if (i >= 0) this.en.casters[i] = nm; return nm;
  }

  setData(d: WallData) {
    // ---- the course: curtain quads along the border wall, glowing top line, ground band; inner wall and border lines
    const ground = (x: number, z: number) => Math.max(this.en.city.height(x, z), 0) + 0.3;
    const P: number[] = [], V: number[] = [], top: number[] = [], low: number[] = [];
    const walk = (l: number[], f: (x0: number, z0: number, x1: number, z1: number) => void) => { for (let i = 0; i + 3 < l.length; i += 2) { const x0 = toX(l[i]), z0 = toZ(l[i + 1]), x1 = toX(l[i + 2]), z1 = toZ(l[i + 3]), k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 40)); for (let j = 0; j < k; j++) f(x0 + ((x1 - x0) * j) / k, z0 + ((z1 - z0) * j) / k, x0 + ((x1 - x0) * (j + 1)) / k, z0 + ((z1 - z0) * (j + 1)) / k); } };
    for (const l of d.wall) walk(l, (x0, z0, x1, z1) => { const y0 = ground(x0, z0), y1 = ground(x1, z1); P.push(x0, y0, z0, x1, y1, z1, x1, y1, z1, x0, y0, z0, x1, y1, z1, x0, y0, z0); V.push(0, 0, 1, 0, 1, 1); top.push(x0, y0, z0, x1, y1, z1); low.push(x0, y0 + 1.5, z0, x1, y1 + 1.5, z1); });
    for (const l of d.water) walk(l, (x0, z0, x1, z1) => { low.push(x0, ground(x0, z0) + 1.5, z0, x1, ground(x1, z1) + 1.5, z1); });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('v', new THREE.Float32BufferAttribute(V, 1));
    this.curtain.geometry.dispose(); this.curtain.geometry = g;
    for (const o of [...this.band, ...this.topLines]) { o.parent?.remove(o); o.geometry.dispose(); (o.material as THREE.Material).dispose(); } this.band = []; this.topLines = [];
    const line = (pos: number[], col: THREE.Color, w: number, a: number, o: { through?: boolean; dashed?: boolean } = {}) => {
      const geo = new LineSegmentsGeometry().setPositions(pos), m = new LineSegments2(geo, new LineMaterial({ color: col, linewidth: w, transparent: true, opacity: a, depthTest: !o.through, depthWrite: false, dashed: !!o.dashed, dashSize: 30, gapSize: 22 }));
      if (o.dashed) m.computeLineDistances(); m.frustumCulled = false; m.renderOrder = o.through ? 44 : 31; return m;
    };
    const rose = new THREE.Color(1, 0.36, 0.7);
    const inner: number[] = [], border: number[] = [];
    for (const l of d.inner) walk(l, (x0, z0, x1, z1) => { inner.push(x0, ground(x0, z0) + 1.2, z0, x1, ground(x1, z1) + 1.2, z1); });
    for (const l of d.border) walk(l, (x0, z0, x1, z1) => { border.push(x0, ground(x0, z0) + 1.2, z0, x1, ground(x1, z1) + 1.2, z1); });
    // the ground band shows through the city from afar (set per frame), the top edge is the glowing line itself
    this.band = [line(low, rose, 9, 0.16, { through: true }), line(low, rose, 3.2, 0.55, { through: true })];
    if (inner.length) this.band.push(line(inner, new THREE.Color(0.95, 0.62, 0.8), 1.6, 0.5, { through: true }));
    if (border.length) this.band.push(line(border, rose, 2, 0.65, { through: true, dashed: true }));
    this.topLines = [line(top, rose.clone().multiplyScalar(1.6), 3.4, 1), line(top, rose, 10, 0.25)];
    this.course.add(...this.band); this.top.add(...this.topLines);
    // ---- the pieces
    this.list = d.pieces?.list ?? []; this.key = ''; this.mode = '';
  }

  private piecesKey(mode: string, lift: number, s: number) { return `${mode}|${lift.toFixed(2)}|${s.toFixed(2)}|${this.list.length}|${this.selected}`; }

  update() {
    const mpp = this.en.mpp, z = zoomOf(mpp);
    if (this.course.visible) {
      const H = SLAB_H * courseLift(z); this.curtainMat.uniforms.uH.value = H; this.top.position.y = H; this.top.updateMatrixWorld(true);
      // the band through the city only while far: close in, buildings should hide what is behind them
      const far = mpp > 2.5; for (const b of this.band) { const m = b.material as LineMaterial; if (m.depthTest === far) { m.depthTest = !far; m.needsUpdate = true; } }
      const k = 1 + U.uLamps.value * 2.2; for (const l of this.topLines) (l.material as LineMaterial).opacity = l === this.topLines[0] ? 1 : Math.min(1, 0.22 * k);
      for (const l of this.topLines) (l.material as LineMaterial).color.setRGB(1, 0.36, 0.7).multiplyScalar(l === this.topLines[0] ? 1.3 + U.uLamps.value * 3.5 : 1 + U.uLamps.value);
    }
    if (!this.pieces.visible || !this.list.length) return;
    const mode = z < 15 ? 'far' : 'near', lift = mode === 'near' ? Math.round(pieceLift(z) * 4) / 4 : 1;
    // far: a row of three (or a tower) scaled to ~30–50 px tall
    const px = 30 + 20 * smooth(10, 14.5, z), s = mode === 'far' ? Math.round(Math.max(1, (px * mpp) / SLAB_H) * 20) / 20 : 1;
    const key = this.piecesKey(mode, lift, s); if (key === this.key) return; this.key = key; this.mode = mode;
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const slabs: [number, number, number, number, number, number][] = [], rows: typeof slabs = [], towers: typeof slabs = []; this.anchors = [];
    for (const p of this.list) {
      const x = toX(p.lon), zz = toZ(p.lat), y = Math.max(0, this.en.city.height(x, zz)), seed = hash01(p.id), id = 'wallpieces:' + p.id, sel = id === this.selected ? 1 : 0, paint = p.mural ? 1 : 0;
      this.anchors.push({ id, x, y, z: zz, tower: p.kind === 'tower' });
      if (p.kind === 'tower') { towers.push([x, y, zz, seed * 6.283, seed, sel]); continue; }
      if (mode === 'far' || !p.paths.length) { const a = this.heading(p); rows.push([x, y, zz, a, seed, sel + paint * 2]); continue; }
      for (const path of p.paths) for (let i = 0; i + 3 < path.length; i += 2) {
        const x0 = toX(path[i]), z0 = toZ(path[i + 1]), x1 = toX(path[i + 2]), z1 = toZ(path[i + 3]), L = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(L / SLAB_W)), a = Math.atan2(-(z1 - z0), x1 - x0);
        for (let j = 0; j < n; j++) { const f = (j + 0.5) / n, sx = x0 + (x1 - x0) * f, sz = z0 + (z1 - z0) * f; slabs.push([sx, Math.max(0, this.en.city.height(sx, sz)), sz, a, seed + j * 0.013, sel + paint * 2]); }
      }
    }
    const put = (m: THREE.InstancedMesh, l: typeof slabs, sc: (i: number) => [number, number, number]) => {
      m = this.fit(m, l.length); const info = m.geometry.getAttribute('iInfo') as THREE.InstancedBufferAttribute;
      l.forEach((r, i) => { q.setFromAxisAngle(up, r[3]); M.compose(P.set(r[0], r[1], r[2]), q, S.set(...sc(i))); m.setMatrixAt(i, M); info.setXYZW(i, r[4], 0, r[5] % 2, r[5] >= 2 ? 1 : 0); });
      m.count = l.length; m.instanceMatrix.needsUpdate = true; info.needsUpdate = true; return m;
    };
    this.slabs = put(this.slabs, slabs, () => [1, lift, 1]); this.rows = put(this.rows, rows, () => [s, s, s]); this.towers = put(this.towers, towers, () => (mode === 'far' ? [s * 0.6, s * 0.6, s * 0.6] : [1, Math.min(lift, 3), 1]));
    for (const m of [this.slabs, this.rows, this.towers]) if (!this.en.casters.includes(m)) this.en.casters.push(m);
    this.scaleNow = mode === 'far' ? s : lift; this.en.sDirty = true;
  }
  private scaleNow = 1;
  /** The direction a piece runs (its longest path), for the row seen from afar. */
  private heading(p: WallPiece) { let best = 0, a = hash01(p.id) * Math.PI; for (const l of p.paths) if (l.length >= 4) { const x0 = toX(l[0]), z0 = toZ(l[1]), x1 = toX(l[l.length - 2]), z1 = toZ(l[l.length - 1]), L = Math.hypot(x1 - x0, z1 - z0); if (L > best) { best = L; a = Math.atan2(-(z1 - z0), x1 - x0); } } return a; }

  /** The piece under a screen point (CSS px): its anchor, from the ground to the top of what is drawn. */
  pick(x: number, y: number, W: number, H: number): { id: string; d: number } | null {
    if (!this.pieces.visible) return null; const cam = this.en.rig.cam, a = new THREE.Vector3(), b = new THREE.Vector3(); let best: { id: string; d: number } | null = null;
    const h = this.mode === 'far' ? SLAB_H * this.scaleNow : SLAB_H * this.scaleNow;
    for (const p of this.anchors) {
      a.set(p.x, p.y, p.z).project(cam); b.set(p.x, p.y + (p.tower ? TOWER_H * (this.mode === 'far' ? 0.6 * this.scaleNow : 1) : h), p.z).project(cam); if (a.z > 1 || b.z > 1) continue;
      const ax = ((a.x + 1) / 2) * W, ay = ((1 - a.y) / 2) * H, bx = ((b.x + 1) / 2) * W, by = ((1 - b.y) / 2) * H, vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy || 1, u = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L2)), d = Math.hypot(x - ax - vx * u, y - ay - vy * u);
      if (d < Math.max(10, Math.sqrt(L2) * 0.35) && (!best || d < best.d)) best = { id: p.id, d };
    }
    return best;
  }
  /** Is the point near the course line on screen (for the line's own card)? Only checked on click. */
  nearCourse(x: number, y: number, W: number, H: number, d: WallData | null): number | null {
    if (!this.course.visible || !d) return null; const cam = this.en.rig.cam, v = new THREE.Vector3(), lift = this.top.position.y; let best = Infinity;
    for (const l of d.wall) { let px = 0, py = 0, ok = false; for (let i = 0; i + 1 < l.length; i += 2) { const X = toX(l[i]), Z = toZ(l[i + 1]); v.set(X, Math.max(0, this.en.city.height(X, Z)) + lift, Z).project(cam); const on = v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2, sx = ((v.x + 1) / 2) * W, sy = ((1 - v.y) / 2) * H; if (on && ok) { const vx = sx - px, vy = sy - py, L2 = vx * vx + vy * vy || 1, u = Math.max(0, Math.min(1, ((x - px) * vx + (y - py) * vy) / L2)); best = Math.min(best, Math.hypot(x - px - vx * u, y - py - vy * u)); } px = sx; py = sy; ok = on; } }
    return best < 7 ? best : null;
  }
  setSelected(id: string | null) { if (id !== this.selected) { this.selected = id; this.key = ''; } }
}
