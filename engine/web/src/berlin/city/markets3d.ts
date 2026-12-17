// The markets in 3D (the classic app's city-markets.ts and _xmas-tree.ts, rebuilt in Three.js for the engine).
// Every Christmas market in season is a big tiered Christmas tree with a gold star, deliberately oversized (50 m at
// street level) and scaled up further when zoomed out so it stays 50–95 px tall and can be found from the whole-city
// view. While the market is open the tree is wrapped in twinkling fairy lights that glow through the engine's bloom at
// night, the star burns bright and a warm glow lies on the ground; closed, the lights are dim embers at night and off by
// day. Weekly markets are thin copper beacons that light up during market hours (from district scale).
// Open or closed follows the lighting clock: a time-of-day preview (Time drawer) previews the markets too.
import * as THREE from 'three';
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Engine } from '../../engine/engine.ts';
import { lightsMat, miniDepth, miniMat } from './shade.ts';
import { Mesh, hash01, rgb, zoomOf, type RGB, type V3 } from './mesh.ts';
import { berlinDay, stateAt } from './hours.ts';
import type { Market, MarketsData } from './types.ts';

/** Tiers: [base radius, base height, apex height] in unit space (1 = the whole tree, star included). */
const TIERS: [number, number, number][] = [[0.36, 0.09, 0.47], [0.29, 0.3, 0.66], [0.21, 0.5, 0.83], [0.13, 0.69, 0.95]];
const STAR_Y = 0.975, TREE_H = 50, LIGHTS = 54;
const LIGHT_COLORS: RGB[] = [rgb(255, 240, 200), rgb(255, 190, 70), rgb(255, 64, 48), rgb(255, 228, 170)];
const at = (k: number, n: number, r: number, y: number, rot = 0): V3 => { const a = (k / n) * Math.PI * 2 + rot; return [Math.cos(a) * r, y, Math.sin(a) * r]; };

/** Trunk, four drooping tiers and a two-plane star (kind 1). */
function treeGeometry(n: number) {
  const m = new Mesh(), bark = rgb(92, 58, 34), rim = rgb(52, 132, 66), mid = rgb(26, 96, 46), apexC = rgb(18, 74, 36), under = rgb(10, 40, 20);
  for (let k = 0; k < 6; k++) { const a0 = at(k, 6, 0.05, 0), a1 = at(k + 1, 6, 0.05, 0), b0 = at(k, 6, 0.04, 0.16), b1 = at(k + 1, 6, 0.04, 0.16); m.tri(a0, b1, a1, bark).tri(a0, b0, b1, bark); }
  TIERS.forEach(([r, y0, y1], i) => {
    const rot = (i % 2) * (Math.PI / n), apex: V3 = [0, y1, 0], centre: V3 = [0, y0 + (y1 - y0) * 0.12, 0];
    for (let k = 0; k < n; k++) {
      const p0 = at(k, n, r, y0, rot), p1 = at(k + 1, n, r, y0, rot), md = at(k + 0.5, n, r * 0.62, y0 + (y1 - y0) * 0.42, rot), tip = at(k + 0.5, n, r * 1.08, y0 - (y1 - y0) * 0.06, rot);
      m.tri(p0, md, tip, [rim, mid, rim]).tri(tip, md, p1, [rim, mid, rim]).tri(p0, apex, md, [rim, apexC, mid]).tri(md, apex, p1, [mid, apexC, rim]).tri(p1, centre, p0, under);
    }
  });
  const gold = rgb(255, 214, 92), R = 0.075, r = 0.03, th = 0.008;
  for (const plane of [0, 1]) for (let k = 0; k < 10; k++) {
    const P = (u: number, v: number, w: number): V3 => (plane ? [w, STAR_Y + v, u] : [u, STAR_Y + v, w]);
    const a0 = Math.PI / 2 + (k / 10) * Math.PI * 2, a1 = Math.PI / 2 + ((k + 1) / 10) * Math.PI * 2, r0 = k % 2 ? r : R, r1 = (k + 1) % 2 ? r : R;
    for (const w of [th, -th]) m.tri(P(0, 0, w), P(Math.cos(a0) * r0, Math.sin(a0) * r0, w * 0.3), P(Math.cos(a1) * r1, Math.sin(a1) * r1, w * 0.3), gold, 1);
  }
  return m.build();
}
function envelope(y: number) { let r = 0; for (const [tr, y0, y1] of TIERS) if (y >= y0 && y <= y1) r = Math.max(r, (tr * (y1 - y)) / (y1 - y0)); return r; }
/** Unit-space fairy lights: a 5-turn spiral hugging the tiers, phase-shifted by the market's seed. */
function lightLayout(seed: number) {
  const out: { p: V3; c: number; ph: number }[] = [];
  for (let k = 0; k < LIGHTS; k++) { const u = (k + 0.5) / LIGHTS, y = 0.13 + u * 0.78, r = envelope(y) * 1.04 + 0.006, a = u * 5.2 * Math.PI * 2 + seed * Math.PI * 2; out.push({ p: [Math.cos(a) * r, y, Math.sin(a) * r], c: (k + Math.floor(seed * 7)) % LIGHT_COLORS.length, ph: ((k * 7 + Math.floor(seed * 11)) % 3) / 3 + seed * 0.1 }); }
  return out;
}

interface Item { m: Market; i: number; open: boolean; seed: number; x: number; y: number; z: number; id: string }

export class Markets3D {
  group = new THREE.Group(); private trees: THREE.InstancedMesh; private glow: THREE.InstancedMesh; private beams: THREE.InstancedMesh; private lights: THREE.Points;
  private xmas: Item[] = []; private weekly: Item[] = []; private data: MarketsData | null = null; private evalMin = -1; private scale = 0; private dirty = true; selected: string | null = null; on = true;
  constructor(private en: Engine, private lightTime: () => number) {
    const day = new THREE.Color();
    this.trees = new THREE.InstancedMesh(treeGeometry(9), miniMat(/* glsl */ `
      float L=uLamps, open=vI.y;
      if(vK>.5){ c=vec3(1.,.80,.34)*(.9+L*(open>.5?6.:2.2)); } else { c+=alb*vec3(1.,.74,.42)*L*(open>.5?.55:.15); c+=alb*.04; }`), 64);
    this.trees.geometry.setAttribute('iInfo', new THREE.InstancedBufferAttribute(new Float32Array(64 * 4), 4));
    this.trees.userData.depth = miniDepth(); this.trees.frustumCulled = false; this.trees.count = 0; this.trees.renderOrder = 10;
    // warm light on the ground under each tree: a flat disc with a soft falloff (instance colour: strength)
    const disc = new THREE.PlaneGeometry(2, 2); disc.rotateX(-Math.PI / 2);
    this.glow = new THREE.InstancedMesh(disc, new THREE.ShaderMaterial({ uniforms: { uLamps: { value: 0 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8,
      vertexShader: 'varying vec2 vU; varying vec3 vC; void main(){ vU=position.xz; vC=instanceColor; gl_Position=projectionMatrix*viewMatrix*modelMatrix*instanceMatrix*vec4(position,1.); }',
      fragmentShader: 'precision highp float; uniform float uLamps; varying vec2 vU; varying vec3 vC; void main(){ float d=length(vU); if(d>1.) discard; float f=pow(1.-d,2.)*.8+pow(1.-d,6.)*.6; gl_FragColor=vec4(vec3(1.,.62,.26)*f*vC.r*(.08+uLamps*1.4),1.); }' }), 64);
    (this.glow.material as THREE.ShaderMaterial).uniforms.uLamps = (this.trees.material as THREE.ShaderMaterial).uniforms.uLamps; this.glow.setColorAt(0, day); this.glow.frustumCulled = false; this.glow.count = 0; this.glow.renderOrder = 8;
    // weekly markets: a beam of copper light, bright at the ground and fading upward (instance colour r: open, g: seed)
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true); cyl.translate(0, 0.5, 0);
    this.beams = new THREE.InstancedMesh(cyl, new THREE.ShaderMaterial({ uniforms: { uLamps: (this.trees.material as THREE.ShaderMaterial).uniforms.uLamps, uTime: (this.trees.material as THREE.ShaderMaterial).uniforms.uTime }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: 'varying float vY; varying vec3 vC; void main(){ vY=position.y; vC=instanceColor; gl_Position=projectionMatrix*viewMatrix*modelMatrix*instanceMatrix*vec4(position,1.); }',
      fragmentShader: 'precision highp float; uniform float uLamps,uTime; varying float vY; varying vec3 vC; void main(){ float f=pow(1.-vY,1.6); float b=.85+.15*sin(uTime*1.6+vC.g*30.); vec3 k=vec3(1.,.55,.26); gl_FragColor=vec4(k*f*b*(vC.r>.5?(.55+uLamps*3.5):(.12+uLamps*.5)),1.); }' }), 256);
    this.beams.setColorAt(0, day); this.beams.frustumCulled = false; this.beams.count = 0; this.beams.renderOrder = 46;
    this.lights = new THREE.Points(new THREE.BufferGeometry(), lightsMat()); this.lights.frustumCulled = false; this.lights.renderOrder = 47;
    this.group.add(this.glow, this.trees, this.beams, this.lights); en.scene.add(this.group); en.casters.push(this.trees);
  }

  setData(d: MarketsData) { this.data = d; this.evalMin = -1; this.dirty = true; }

  /** Which markets show, and which are open, at the lighting clock's time (once a minute). */
  private evaluate(now: number) {
    const d = this.data; if (!d) return; const min = Math.floor(now / 60e3); if (min === this.evalMin) return; this.evalMin = min;
    const day = berlinDay(now), x: Item[] = [], w: Item[] = [];
    d.markets.forEach((m, i) => {
      if (m.kind === 'xmas' && !(m.from && m.to && m.from <= day && day <= m.to)) return;
      const X = toX(m.lon), Z = toZ(m.lat), it: Item = { m, i, open: stateAt(d.hours.iv[i], d.hours, now).status === 'open', seed: hash01(m.id), x: X, y: Math.max(0, this.en.city.height(X, Z)), z: Z, id: 'markets:' + m.id };
      (m.kind === 'xmas' ? x : w).push(it);
    });
    const key = (l: Item[]) => l.map((q) => q.id + q.open).join();
    if (key(x) !== key(this.xmas) || key(w) !== key(this.weekly)) { this.xmas = x; this.weekly = w; this.dirty = true; }
  }

  /** Tree scale at the current view: 1 close in, growing when zoomed out so a tree stays ~50–95 px tall. */
  private treeScale() { const mpp = this.en.mpp, z = zoomOf(mpp), px = 50 + 45 * Math.min(1, Math.max(0, (z - 10) / 5)); return Math.round(Math.max(1, (px * mpp) / TREE_H) * 50) / 50; }

  update() {
    this.group.visible = this.on; if (!this.on || !this.data) return;
    this.evaluate(this.lightTime());
    const s = this.treeScale(), mpp = this.en.mpp; if (Math.abs(s / this.scale - 1) > 0.06) { this.scale = s; this.dirty = true; } /* a drifting camera nudges the scale every frame; rebuilding for each nudge re-uploads every market */
    const showWeekly = mpp < 9; if (showWeekly !== this.beams.visible) { this.beams.visible = showWeekly; this.dirty = true; }
    if (this.dirty) this.rebuild();
  }

  private rebuild() {
    this.dirty = false; const H = TREE_H * this.scale, M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), S = new THREE.Vector3(), c = new THREE.Color();
    const info = this.trees.geometry.getAttribute('iInfo') as THREE.InstancedBufferAttribute, n = Math.min(64, this.xmas.length);
    const pos: number[] = [], lc: number[] = [], li: number[] = [];
    for (let i = 0; i < n; i++) {
      const it = this.xmas[i]; q.setFromAxisAngle(up, it.seed * Math.PI * 2); M.compose(P.set(it.x, it.y, it.z), q, S.set(H, H, H)); this.trees.setMatrixAt(i, M); info.setXYZW(i, it.seed, it.open ? 1 : 0, it.id === this.selected ? 1 : 0, 0);
      const r = H * (it.open ? 0.85 : 0.5); M.compose(P.set(it.x, it.y + 0.4, it.z), new THREE.Quaternion(), S.set(r, 1, r)); this.glow.setMatrixAt(i, M); this.glow.setColorAt(i, c.setRGB(it.open ? 1 : 0.2, 0, 0));
      const cos = Math.cos(it.seed * Math.PI * 2), sin = Math.sin(it.seed * Math.PI * 2);
      for (const l of lightLayout(it.seed)) { const lx = l.p[0] * cos + l.p[2] * sin, lz = -l.p[0] * sin + l.p[2] * cos; pos.push(it.x + lx * H, it.y + l.p[1] * H, it.z + lz * H); lc.push(...LIGHT_COLORS[l.c]); li.push(l.ph, it.open ? 1 : 0, 0.02 * H, 0); }
      pos.push(it.x, it.y + STAR_Y * H, it.z); lc.push(1, 0.86, 0.5); li.push(it.seed, it.open ? 1 : 0, 0.17 * H, 1);
    }
    this.trees.count = n; this.glow.count = n; for (const a of [this.trees.instanceMatrix, info, this.glow.instanceMatrix, this.glow.instanceColor!]) a.needsUpdate = true;
    let b = 0;
    if (this.beams.visible) for (const it of this.weekly) {
      if (b >= 256) break; const h = it.open ? 70 + 20 * it.seed : 12, r = Math.max(1.6, Math.min(6, this.en.mpp * 1.2));
      M.compose(P.set(it.x, it.y, it.z), new THREE.Quaternion(), S.set(r, h, r)); this.beams.setMatrixAt(b, M); this.beams.setColorAt(b, c.setRGB(it.open ? 1 : 0, it.seed, 0)); b++;
      pos.push(it.x, it.y + h, it.z); lc.push(1, 0.62, 0.32); li.push(it.seed, it.open ? 1 : 0, 9, 2);
    }
    this.beams.count = b; this.beams.instanceMatrix.needsUpdate = true; if (this.beams.instanceColor) this.beams.instanceColor.needsUpdate = true;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('lc', new THREE.Float32BufferAttribute(lc, 3)); g.setAttribute('li', new THREE.Float32BufferAttribute(li, 4));
    this.lights.geometry.dispose(); this.lights.geometry = g;
    this.en.sDirty = true;
  }

  /** The market under a screen point (CSS px), or null: trees by their projected trunk-to-star line, beacons by their head. */
  pick(x: number, y: number, W: number, H: number): { id: string; d: number } | null {
    if (!this.on || !this.group.visible) return null; const cam = this.en.rig.cam, a = new THREE.Vector3(), b = new THREE.Vector3(); let best: { id: string; d: number } | null = null;
    const scr = (v: THREE.Vector3) => { v.project(cam); return v.z < 1 && v.z > -1 ? [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H] : null; };
    const T = TREE_H * this.scale;
    for (const it of this.xmas) {
      const p = scr(a.set(it.x, it.y + T * 0.05, it.z)), t = scr(b.set(it.x, it.y + T * 0.97, it.z)); if (!p || !t) continue;
      const vx = t[0] - p[0], vy = t[1] - p[1], L = Math.hypot(vx, vy) || 1, u = Math.max(0, Math.min(1, ((x - p[0]) * vx + (y - p[1]) * vy) / (L * L))), d = Math.hypot(x - p[0] - vx * u, y - p[1] - vy * u), wid = Math.max(9, L * 0.3 * (1 - u));
      if (d < wid && (!best || d < best.d)) best = { id: it.id, d };
    }
    if (this.beams.visible) for (const it of this.weekly) { const h = it.open ? 70 + 20 * it.seed : 12, t = scr(a.set(it.x, it.y + h, it.z)), p = scr(b.set(it.x, it.y, it.z)); for (const q of [t, p]) if (q) { const d = Math.hypot(x - q[0], y - q[1]); if (d < 11 && (!best || d < best.d)) best = { id: it.id, d }; } }
    return best;
  }
  setSelected(id: string | null) { if (id !== this.selected) { this.selected = id; this.dirty = true; } }
  counts() { return { xmas: this.xmas.length, open: this.xmas.filter((x) => x.open).length, weekly: this.weekly.length, weeklyOpen: this.weekly.filter((x) => x.open).length }; }
}
