import * as THREE from 'three';
import { focusShift, mppForDist, nearAngle } from '../../../../shared/follow-framing.ts';

export interface Pose { x: number; z: number; dist: number; az: number; tilt: number }
/** How Follow frames its vehicle (see shared/follow-framing.ts): the pose to ease into, the zoom range the visitor may
 *  use while following, where on screen the vehicle sits (clear of the cards) and its heading, which the camera keeps
 *  its bearing relative to (three-quarters from behind) unless the visitor turns it. */
export interface FollowFrame { dist: number; tilt: number; az?: number; range: [number, number]; offset?: () => [number, number]; heading?: () => number | null }
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Long-lens orbit camera: the narrow field of view gives the miniature, near-isometric look. */
export class CameraRig {
  cam = new THREE.PerspectiveCamera(20, 1, 10, 200000);
  /** az: compass bearing the camera looks toward; tilt: degrees above the horizon */
  pose: Pose = { x: 900, z: -300, dist: 6400, az: 318, tilt: 42 };
  goal: Pose = { ...this.pose };
  focus = new THREE.Vector3(); private focusY = 10;
  follow: (() => THREE.Vector3 | null) | null = null;
  onUser: (() => void) | null = null; onFollowLost: (() => void) | null = null;
  private fly: { a: Pose; b: Pose; t: number; T: number; hop: number } | null = null;
  private ptr = new Map<number, { x: number; y: number }>(); private mode: 'pan' | 'rot' | null = null; private grab: THREE.Vector3 | null = null; private pinch = 0; private pinchAng = 0; private vel = { x: 0, z: 0 }; private moved = 0;
  private keys = new Set<string>(); drift = 0; private followBlend = 0;
  frame: FollowFrame | null = null; private intro: { a: Pose; t: number; T: number } | null = null; private turned = 0; private rel: number | null = null;
  constructor(private el: HTMLElement, private groundAt: (r: THREE.Ray, o?: THREE.Vector3) => THREE.Vector3 | null, private h: (x: number, z: number) => number) {
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId); this.ptr.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.moved = 0; this.vel.x = this.vel.z = 0;
      if (this.ptr.size === 1) { this.mode = e.button === 2 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button === 1 ? 'rot' : 'pan'; this.grab = this.rayGround(e.clientX, e.clientY); } else { this.mode = null; const [a, b] = [...this.ptr.values()]; this.pinch = Math.hypot(a.x - b.x, a.y - b.y); this.pinchAng = Math.atan2(b.y - a.y, b.x - a.x); }
    });
    el.addEventListener('pointermove', (e) => {
      const p = this.ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; this.moved += Math.abs(dx) + Math.abs(dy);
      if (this.ptr.size === 2) {
        p.x = e.clientX; p.y = e.clientY; const [a, b] = [...this.ptr.values()], d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x); this.user(true); this.turned = performance.now();
        if (this.pinch > 0) this.goal.dist = this.clampDist(this.goal.dist * (this.pinch / Math.max(d, 1))); let da = ang - this.pinchAng; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI; this.goal.az -= (da * 180) / Math.PI; this.goal.tilt = clamp(this.goal.tilt + dy * 0.06, 12, 89); this.pinch = d; this.pinchAng = ang; return;
      }
      if (this.moved < 4) return; p.x = e.clientX; p.y = e.clientY;
      if (this.mode === 'rot') { this.user(true); this.turned = performance.now(); this.goal.az -= dx * 0.28; this.goal.tilt = clamp(this.goal.tilt + dy * 0.2, 12, 89); }
      else if (this.mode === 'pan') { this.user(); const g = this.rayGround(e.clientX, e.clientY); if (g && this.grab) { const mx = this.grab.x - g.x, mz = this.grab.z - g.z; this.goal.x += mx; this.goal.z += mz; this.pose.x += mx; this.pose.z += mz; this.vel.x = this.vel.x * 0.6 + mx * 0.4; this.vel.z = this.vel.z * 0.6 + mz * 0.4; this.place(); } else this.grab = g; }
    });
    const up = (e: PointerEvent) => { if (this.ptr.delete(e.pointerId) && this.mode === 'pan' && this.moved > 4) { this.goal.x += this.vel.x * 7; this.goal.z += this.vel.z * 7; } this.mode = null; if (this.ptr.size === 1) { const [p] = this.ptr.values(); this.mode = 'pan'; this.grab = this.rayGround(p.x, p.y); } };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('wheel', (e) => {
      e.preventDefault(); this.user(true); const k = Math.exp(clamp(e.deltaY * (e.deltaMode ? 18 : 1), -240, 240) * (e.ctrlKey ? 0.006 : 0.0016)), nd = this.clampDist(this.goal.dist * k), f = nd / this.goal.dist;
      if (!this.follow) { const g = this.rayGround(e.clientX, e.clientY); if (g && g.distanceTo(this.focus) < this.goal.dist * 1.5) { this.goal.x += (g.x - this.goal.x) * (1 - f); this.goal.z += (g.z - this.goal.z) * (1 - f); } } this.goal.dist = nd;
    }, { passive: false });
    addEventListener('keydown', (e) => { if ((e.target as HTMLElement).closest?.('input,textarea')) return; if (!e.metaKey && !e.ctrlKey) this.keys.add(e.key.toLowerCase()); }); addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase())); addEventListener('blur', () => this.keys.clear());
  }
  /** a finger wobbles more than a mouse: a tap that moved under 14 px still counts as a tap */
  get wasDrag() { return this.moved > (matchMedia('(pointer: coarse)').matches ? 14 : 6); }
  private user(keepFollow = false) { this.fly = null; this.intro = null; this.drift = 0; if (!keepFollow && this.follow) { this.follow = null; this.frame = null; this.onFollowLost?.(); } this.onUser?.(); }
  /** Zoom limits: the city-wide ones, narrowed to the Follow framing's range while following. */
  private clampDist(d: number) { const r = this.follow && this.frame ? this.frame.range : null; return r ? clamp(d, Math.max(50, r[0]), Math.min(130000, r[1])) : clamp(d, 220, 130000); }
  ray(cx: number, cy: number) { const r = this.el.getBoundingClientRect(), v = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), rc = new THREE.Raycaster(); rc.setFromCamera(v, this.cam); return rc.ray; }
  private rayGround(cx: number, cy: number) { return this.groundAt(this.ray(cx, cy), new THREE.Vector3()); }
  flyTo(p: Partial<Pose>, T?: number) {
    const a = { ...this.pose }, b = { ...this.goal, ...p }; b.az = a.az + ((((b.az - a.az) % 360) + 540) % 360) - 180; const d = Math.hypot(b.x - a.x, b.z - a.z), hop = Math.max(0, d * 1.1 - Math.max(a.dist, b.dist)) * 0.8;
    this.follow = null; this.frame = null; this.intro = null; this.fly = { a, b, t: 0, T: T ?? clamp(0.9 + Math.log10(1 + d / 400) * 0.9, 0.9, 4), hop }; this.goal = { ...b };
  }
  /** Follow a moving point. With a frame, the camera eases into the framed view over a second or two while already
   *  tracking the point, then follows it there; zooming and turning stay the visitor's, within the frame's range. */
  startFollow(fn: () => THREE.Vector3 | null, frame?: FollowFrame) {
    this.follow = fn; this.fly = null; this.followBlend = 0; this.frame = frame ?? null; this.rel = null; this.turned = 0; this.intro = null;
    if (frame) {
      const v = fn(); Object.assign(this.goal, { dist: frame.dist, tilt: frame.tilt }); if (frame.az != null) this.goal.az = nearAngle(frame.az, this.pose.az);
      const d = v ? Math.hypot(v.x - this.pose.x, v.z - this.pose.z) : 0, zr = Math.abs(Math.log(frame.dist / this.pose.dist));
      this.intro = { a: { ...this.pose }, t: 0, T: clamp(1 + Math.log10(1 + d / 400) * 0.8 + zr * 0.22, 1.1, 3.2) };
    }
  }
  stopFollow() { this.follow = null; this.frame = null; this.intro = null; }
  snap(p: Partial<Pose>) { Object.assign(this.pose, p); Object.assign(this.goal, p); this.fly = null; }
  private place() {
    const p = this.pose, t = (p.tilt * Math.PI) / 180, a = (p.az * Math.PI) / 180; this.focus.set(p.x, this.focusY, p.z);
    this.cam.position.set(p.x - Math.sin(a) * Math.cos(t) * p.dist, this.focusY + Math.sin(t) * p.dist, p.z + Math.cos(a) * Math.cos(t) * p.dist); this.cam.up.set(0, 1, 0);
    this.cam.lookAt(this.focus); this.cam.near = Math.max(8, p.dist * 0.12); this.cam.far = Math.max(16000, p.dist * (p.tilt < 25 ? 9 : 5) + 12000); this.cam.updateProjectionMatrix(); this.cam.updateMatrixWorld(true);
  }
  update(dt: number) {
    const g = this.goal, p = this.pose;
    if (this.keys.size) {
      const K = (k: string) => this.keys.has(k), s = g.dist * 0.42 * dt, a = (g.az * Math.PI) / 180, fw = (K('arrowup') || K('w') ? 1 : 0) - (K('arrowdown') || K('s') ? 1 : 0), rt = (K('arrowright') || K('d') ? 1 : 0) - (K('arrowleft') || K('a') ? 1 : 0);
      if (fw || rt) { this.user(); g.x += (Math.sin(a) * fw + Math.cos(a) * rt) * s; g.z += (-Math.cos(a) * fw + Math.sin(a) * rt) * s; }
      const ro = (K('q') ? 1 : 0) - (K('e') ? 1 : 0); if (ro) { this.user(true); this.turned = performance.now(); g.az += ro * 55 * dt; } const ti = (K('r') ? 1 : 0) - (K('f') ? 1 : 0); if (ti) { this.user(true); g.tilt = clamp(g.tilt + ti * 34 * dt, 12, 89); }
      const zo = (K('-') || K('_') ? 1 : 0) - (K('=') || K('+') ? 1 : 0); if (zo) { this.user(true); g.dist = this.clampDist(g.dist * Math.exp(zo * dt * 1.4)); }
    }
    if (this.drift) g.az += this.drift * dt;
    if (this.fly) {
      const f = this.fly; f.t = Math.min(1, f.t + dt / f.T); const e = ease(f.t), L = (a: number, b: number) => a + (b - a) * e; p.x = L(f.a.x, f.b.x); p.z = L(f.a.z, f.b.z); p.az = L(f.a.az, f.b.az); p.tilt = L(f.a.tilt, f.b.tilt); p.dist = Math.exp(L(Math.log(f.a.dist), Math.log(f.b.dist))) + Math.sin(f.t * Math.PI) ** 2 * f.hop; if (f.t >= 1) this.fly = null; else { Object.assign(g, f.b); }
    } else {
      if (this.follow) {
        const v = this.follow();
        if (!v) { this.follow = null; this.frame = null; this.intro = null; this.onFollowLost?.(); }
        else {
          const fr = this.frame;
          if (fr?.heading) {
            // keep the bearing where it is relative to the direction of travel: a train that turns is still seen from
            // behind and to the side. While (and just after) the visitor turns the camera, their angle becomes the new one.
            const hd = fr.heading();
            if (hd != null && Number.isFinite(hd)) {
              const want = this.rel == null ? 0 : nearAngle(hd + this.rel, g.az) - g.az;
              // a jump of more than 120 degrees is a reversal at a terminus or a re-matched track, not a turn: keep the view
              if (this.rel == null || performance.now() - this.turned < 900 || Math.abs(want) > 120) this.rel = nearAngle(g.az - hd, 0);
              else if (!this.intro) g.az += want * (1 - Math.exp(-dt * 0.5));
            }
          }
          let gx = v.x, gz = v.z;
          if (fr?.offset) { const [dx, dz] = focusShift(fr.offset(), mppForDist(g.dist, this.el.clientHeight || 1, this.cam.fov), g.az, g.tilt); gx += dx; gz += dz; }
          g.x = gx; g.z = gz; this.followBlend = Math.min(1, this.followBlend + dt * 0.7);
        }
      }
      g.x = clamp(g.x, -26000, 29000); g.z = clamp(g.z, -27000, 25000);
      const k = 1 - Math.exp(-dt * 9), kp = this.follow ? 1 - Math.exp(-dt * (2 + 10 * this.followBlend)) : this.mode === 'pan' ? 1 : 1 - Math.exp(-dt * 6); if (this.intro && this.follow) {
        // ease from where the camera was into the framed view; the end of the move is wherever the vehicle is now
        const it = this.intro; it.t = Math.min(1, it.t + dt / it.T); const e = ease(it.t), L = (a: number, b: number) => a + (b - a) * e;
        p.x = L(it.a.x, g.x); p.z = L(it.a.z, g.z); p.az = L(it.a.az, g.az); p.tilt = L(it.a.tilt, g.tilt); p.dist = Math.exp(L(Math.log(it.a.dist), Math.log(g.dist)));
        if (it.t >= 1) { this.intro = null; this.followBlend = 1; }
      } else { p.x += (g.x - p.x) * kp; p.z += (g.z - p.z) * kp; p.dist *= Math.exp((Math.log(g.dist) - Math.log(p.dist)) * k); p.az += (g.az - p.az) * k; p.tilt += (g.tilt - p.tilt) * k; }
    }
    const fy = this.follow?.()?.y ?? Math.max(0, this.h(p.x, p.z)); this.focusY += (fy - this.focusY) * (1 - Math.exp(-dt * 4)); this.place();
  }
  resize(w: number, h: number) { this.cam.aspect = w / h; this.place(); }
}
