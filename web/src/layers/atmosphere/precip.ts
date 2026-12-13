// Screen overlay for the weather you'd feel at the camera: rain streaks, snowflakes, sleet, mist, an overcast "lid"
// near the horizon and lightning. Particles live in a small 3D volume in front of the camera (metres, world-aligned)
// and are projected with the map camera, so they fall in perspective, slant with the real wind and turn with the view.
import { project, unproject, type Cam } from './camera.ts';
import type { Precipitation } from './grade.ts';

export interface PrecipInputs {
  cam: Cam;
  kind: Precipitation;
  /** mm/h */
  rate: number;
  /** Wind towards east/north, m/s (real, not sped up). */
  windX: number; windY: number;
  overcast: number; fog: number; storm: boolean;
  /** 0 night … 1 day. */
  day: number;
}

const MAX = 3200;
const RAIN = 0, SNOW = 1, PELLET = 2;
const sstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export class PrecipOverlay {
  readonly canvas: HTMLCanvasElement;
  readonly flash: HTMLDivElement;
  private ctx: CanvasRenderingContext2D;
  private p = new Float32Array(MAX * 3);
  private v = new Float32Array(MAX * 3);
  private age = new Float32Array(MAX);
  private kind = new Uint8Array(MAX);
  private phase = new Float32Array(MAX);
  private alive = 0; // active particle count (smoothly approaches the target)
  private flakes: HTMLCanvasElement;
  private lastT = 0;
  private dpr = 1;
  private reducedMotion: boolean;
  private nextFlash = 0;
  private flashSeq: [number, number][] | null = null;
  private flashStart = 0;
  private lightningCbs = new Set<(level: number) => void>();
  visible = true;
  /** Particles drawn last frame (perf notes). */
  drawn = 0;

  constructor(container: HTMLElement) {
    this.reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'atmo-precip';
    Object.assign(this.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '1' });
    this.flash = document.createElement('div');
    this.flash.className = 'atmo-lightning';
    Object.assign(this.flash.style, {
      position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '1', opacity: '0',
      background: 'radial-gradient(ellipse 90% 70% at 50% 8%, rgba(232,238,255,0.95), rgba(190,205,255,0.45) 45%, rgba(120,140,200,0.12) 80%)',
    });
    // Insert right after the map canvas container so the HUD and map controls stay on top.
    const ref = container.querySelector('.maplibregl-canvas-container');
    container.insertBefore(this.canvas, ref?.nextSibling ?? null);
    container.insertBefore(this.flash, this.canvas.nextSibling);
    this.ctx = this.canvas.getContext('2d')!;
    this.flakes = document.createElement('canvas');
    this.flakes.width = this.flakes.height = 32;
    const fc = this.flakes.getContext('2d')!;
    const g = fc.createRadialGradient(16, 16, 0, 16, 16, 16);
    // White core with a faint cool rim, so flakes still read against a bright, snowy city.
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.4, 'rgba(250,252,255,0.9)');
    g.addColorStop(0.62, 'rgba(150,162,182,0.45)'); g.addColorStop(1, 'rgba(150,162,182,0)');
    fc.fillStyle = g; fc.fillRect(0, 0, 32, 32);
  }

  onLightning(cb: (level: number) => void): () => void {
    this.lightningCbs.add(cb);
    return () => this.lightningCbs.delete(cb);
  }

  destroy() { this.canvas.remove(); this.flash.remove(); this.lightningCbs.clear(); }

  private resize(cam: Cam) {
    this.dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const W = Math.round(cam.w * this.dpr), H = Math.round(cam.h * this.dpr);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
  }

  private spawn(i: number, cam: Cam, k: number, windX: number, windY: number, fresh: boolean) {
    const far = k === SNOW ? 16 : 24, near = k === SNOW ? 0.8 : 2;
    const d = near + (far - near) * Math.pow(Math.random(), 0.85);
    const sx = (Math.random() * 1.2 - 0.1) * cam.w, sy = (Math.random() * 1.25 - 0.15) * cam.h;
    const q = unproject(cam, sx, sy, d);
    this.p[i * 3] = q[0]; this.p[i * 3 + 1] = q[1]; this.p[i * 3 + 2] = q[2];
    const j = 0.85 + Math.random() * 0.3;
    if (k === SNOW) { this.v[i * 3] = windX * 0.8 * j; this.v[i * 3 + 1] = windY * 0.8 * j; this.v[i * 3 + 2] = -(0.8 + Math.random() * 0.6); }
    else if (k === PELLET) { this.v[i * 3] = windX * j; this.v[i * 3 + 1] = windY * j; this.v[i * 3 + 2] = -(4 + Math.random() * 2); }
    else { this.v[i * 3] = windX * j; this.v[i * 3 + 1] = windY * j; this.v[i * 3 + 2] = -(6.5 + Math.random() * 3); }
    this.kind[i] = k;
    this.phase[i] = Math.random() * 100;
    this.age[i] = fresh ? -Math.random() * 0.5 : 0; // negative age = not yet faded in
  }

  update(i: PrecipInputs, nowMs: number): void {
    const { cam } = i;
    const dt = this.lastT ? Math.min(0.05, (nowMs - this.lastT) / 1000) : 0;
    this.lastT = nowMs;
    this.updateLightning(i, nowMs);
    const horizon = sstep(35, 72, cam.pitch);
    const wetHaze = i.kind === 'none' ? 0 : Math.min(1, i.rate / 6);
    const top = Math.min(0.85, i.fog * 0.75 * (0.4 + 0.6 * horizon) + i.overcast * 0.22 * horizon + wetHaze * 0.25);
    const veil = i.fog * 0.28 + wetHaze * 0.06;
    const rate = Math.max(0, i.rate);
    let target = 0;
    if (i.kind === 'rain') target = 260 + 850 * Math.sqrt(Math.min(rate, 12));
    else if (i.kind === 'snow') target = 600 + 1500 * Math.sqrt(Math.min(rate, 4));
    else if (i.kind === 'sleet') target = 360 + 800 * Math.sqrt(Math.min(rate, 8));
    if (this.reducedMotion) target *= 0.4;
    target = Math.min(MAX, Math.round(target));
    // Nothing to draw (dry, clear, or looking straight down under a plain overcast): clear once, then hide the
    // canvas, so a full-screen transparent layer isn't cleared and composited every frame.
    const blank = !this.visible || (top <= 0.005 && veil <= 0.01 && !this.alive && !target);
    this.canvas.style.display = blank ? 'none' : '';
    if (blank) {
      this.drawn = 0;
      if (!this.visible) this.alive = 0;
      return;
    }
    this.resize(cam);
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, cam.w, cam.h);

    // ---- veils: mist / fog, overcast lid towards the horizon ----
    const nightTint = (dayC: number[], nightC: number[]) => dayC.map((c, k) => Math.round(nightC[k] + (c - nightC[k]) * i.day));
    if (top > 0.005 || veil > 0.01) {
      const [r, g, b] = nightTint([206, 211, 218], [34, 38, 50]);
      const grad = ctx.createLinearGradient(0, 0, 0, cam.h * (0.35 + 0.45 * i.fog));
      grad.addColorStop(0, `rgba(${r},${g},${b},${top})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, cam.w, cam.h);
      if (veil > 0.01) { ctx.fillStyle = `rgba(${r},${g},${b},${veil})`; ctx.fillRect(0, 0, cam.w, cam.h); }
    }

    // ---- particles ----
    // Ease the population (fade in/out instead of popping).
    const prev = this.alive;
    const diff = target - this.alive;
    if (diff) this.alive += Math.sign(diff) * Math.min(Math.abs(diff), Math.max(1, Math.round(Math.abs(diff) * Math.min(1, dt * 1.5))));
    const pick = () => (i.kind === 'snow' ? SNOW : i.kind === 'sleet' ? (Math.random() < 0.5 ? SNOW : PELLET) : RAIN);
    for (let k = prev; k < this.alive; k++) this.spawn(k, cam, pick(), i.windX, i.windY, true);
    if (!this.alive) { this.drawn = 0; return; }

    // Rain reads darker than a bright daytime city and lighter than the lit night city.
    const light = i.kind === 'rain' ? nightTint([118, 132, 152], [176, 188, 210]) : nightTint([214, 222, 236], [150, 162, 186]);
    const intensity = 0.55 + 0.45 * Math.min(1, rate / 3);
    const dotColor = `rgb(${light[0] + 30},${light[1] + 25},${light[2] + 15})`;
    // Rain streaks are batched into three depth buckets (one stroke call each).
    const buckets: [number, number, number][] = [[0, 9, 1.5], [9, 15, 1.05], [15, 99, 0.75]]; // depth range, width
    const paths = buckets.map(() => new Path2D());
    const pellets = new Path2D();
    let drawn = 0;
    const shutterRain = 0.03, shutterPellet = 0.014;
    ctx.globalCompositeOperation = 'source-over';
    for (let k = 0; k < this.alive; k++) {
      const o = k * 3, kind = this.kind[k];
      this.age[k] += dt;
      let vx = this.v[o], vy = this.v[o + 1];
      if (kind === SNOW) { const s = Math.sin(nowMs * 0.0011 + this.phase[k]) * 0.45; vx += s * cam.right[0]; vy += s * cam.right[1]; }
      this.p[o] += vx * dt; this.p[o + 1] += vy * dt; this.p[o + 2] += this.v[o + 2] * dt;
      const a = project(cam, this.p[o], this.p[o + 1], this.p[o + 2], 0.4);
      const life = kind === SNOW ? 14 : 2.5;
      if (!a || a[0] < -0.2 * cam.w || a[0] > 1.2 * cam.w || a[1] < -0.35 * cam.h || a[1] > 1.25 * cam.h || a[2] > 30 || this.age[k] > life) {
        const keep = (i.kind === 'rain' && kind === RAIN) || (i.kind === 'snow' && kind === SNOW) || (i.kind === 'sleet' && kind !== RAIN);
        this.spawn(k, cam, keep ? kind : pick(), i.windX, i.windY, false);
        continue;
      }
      if (this.age[k] < 0) continue;
      const fade = Math.min(1, this.age[k] / 0.25);
      if (kind === SNOW) {
        const r = Math.max(0.9, Math.min(9, (cam.f * 0.02) / a[2]));
        ctx.globalAlpha = fade * Math.min(1, 0.5 + 4 / a[2]) * (0.7 + 0.3 * i.day);
        if (r < 1.4) { ctx.fillStyle = dotColor; ctx.fillRect(a[0] - r * 0.5, a[1] - r * 0.5, r, r); }
        else ctx.drawImage(this.flakes, a[0] - r, a[1] - r, r * 2, r * 2);
      } else {
        const sh = kind === PELLET ? shutterPellet : shutterRain;
        const b = project(cam, this.p[o] - this.v[o] * sh, this.p[o + 1] - this.v[o + 1] * sh, this.p[o + 2] - this.v[o + 2] * sh, 0.2);
        if (!b) continue;
        if (kind === PELLET) { pellets.moveTo(a[0], a[1]); pellets.lineTo(b[0], b[1]); }
        else {
          const bi = a[2] < 9 ? 0 : a[2] < 15 ? 1 : 2;
          paths[bi].moveTo(a[0], a[1]); paths[bi].lineTo(b[0], b[1]);
        }
      }
      drawn++;
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    const alphas = [0.5, 0.36, 0.24];
    paths.forEach((p, bi) => {
      ctx.strokeStyle = `rgba(${light[0]},${light[1]},${light[2]},${alphas[bi] * intensity})`;
      ctx.lineWidth = buckets[bi][2];
      ctx.stroke(p);
    });
    ctx.strokeStyle = `rgba(${light[0] + 30},${light[1] + 25},${light[2] + 15},0.55)`;
    ctx.lineWidth = 1.8;
    ctx.stroke(pellets);
    this.drawn = drawn;
  }

  private updateLightning(i: PrecipInputs, nowMs: number) {
    if (!i.storm || !this.visible || this.reducedMotion) {
      if (this.flashSeq) { this.flashSeq = null; this.flash.style.opacity = '0'; this.lightningCbs.forEach((cb) => cb(0)); }
      this.nextFlash = 0;
      return;
    }
    if (!this.nextFlash) this.nextFlash = nowMs + 3000 + Math.random() * 6000;
    if (!this.flashSeq && nowMs >= this.nextFlash) {
      const peak = 0.55 + Math.random() * 0.45;
      this.flashSeq = Math.random() < 0.6
        ? [[0, 0], [45, peak], [110, 0.12], [170, peak * 0.7], [260, 0.08], [700, 0]]
        : [[0, 0], [60, peak * 0.8], [180, 0.1], [520, 0]];
      this.flashStart = nowMs;
      this.flash.style.background = `radial-gradient(ellipse 90% 70% at ${20 + Math.random() * 60}% 6%, rgba(232,238,255,0.95), rgba(190,205,255,0.45) 45%, rgba(120,140,200,0.12) 80%)`;
      this.nextFlash = nowMs + 7000 + Math.random() * 18000;
    }
    if (this.flashSeq) {
      const t = nowMs - this.flashStart, s = this.flashSeq;
      let level = 0;
      if (t >= s[s.length - 1][0]) { this.flashSeq = null; }
      else for (let k = 1; k < s.length; k++) if (t < s[k][0]) { const [t0, l0] = s[k - 1], [t1, l1] = s[k]; level = l0 + (l1 - l0) * ((t - t0) / (t1 - t0)); break; }
      this.flash.style.opacity = String((level * 0.3).toFixed(3));
      this.lightningCbs.forEach((cb) => cb(level));
    }
  }
}
