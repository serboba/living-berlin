// Plays the radar drape's frames. The engine itself drapes one image (main.ts radar(): the env reading `radar`
// {url, bounds}); when that reading also carries `frames` (the last hour, oldest first, then Bright Sky's forecast,
// each marked `forecast`, each a data URL over the same bounds), this swaps them through the drape's texture: about
// half a second each, with a longer hold on "now" (the newest observed picture, the image main.ts loaded) and on the
// last frame. The timeline (berlin/extras/timeline.ts) pauses it, scrubs it and plays it again; stop() puts the
// "now" image back.
import * as THREE from 'three';

export interface RadarFrame { t: number; url: string; forecast?: boolean }

const STEP_MS = 450, HOLD_MS = 2600;

export class RadarLoop {
  private key = ''; private tex: (THREE.Texture | null)[] = []; private timer: ReturnType<typeof setTimeout> | undefined; private base: THREE.Texture | null = null; private mat: THREE.ShaderMaterial | null = null; private mesh: THREE.Mesh | null = null;
  /** The frames being shown (oldest first); `now` is the index of the newest observed one. */
  frames: RadarFrame[] = []; now = -1; i = -1; playing = true;
  private subs = new Set<() => void>();
  /** Called whenever the frame, the frames or play/pause change. */
  onChange(f: () => void) { this.subs.add(f); return () => this.subs.delete(f); }
  private fire() { for (const f of this.subs) f(); }

  /** Stops the loop and leaves the drape on the image main.ts loaded. */
  stop() {
    if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    if (this.mat && this.base) this.mat.uniforms.t.value = this.base;
    this.mat = null; this.base = null; this.mesh = null; this.i = -1; this.fire();
  }

  /** Starts showing `frames` on the drape `mesh`, whose texture is the newest observed frame. */
  play(mesh: THREE.Mesh, frames: RadarFrame[] | undefined) {
    this.stop();
    if (!frames || frames.length < 2) { this.frames = frames ?? []; this.now = this.frames.length - 1; this.fire(); return; }
    const mat = mesh.material as THREE.ShaderMaterial;
    this.mat = mat; this.base = mat.uniforms.t.value; this.mesh = mesh;
    let now = -1; frames.forEach((f, k) => { if (!f.forecast) now = k; });
    this.frames = frames; this.now = now < 0 ? frames.length - 1 : now; this.i = this.now;
    const key = frames.map((f) => f.t + (f.forecast ? 'f' : '')).join(',');
    const go = () => { if (this.mat !== mat) return; this.i = this.now; this.fire(); if (this.playing) this.schedule(HOLD_MS); };
    if (key === this.key) { go(); return; }
    for (const t of this.tex) t?.dispose(); this.tex = frames.map(() => null); this.key = key;
    const loader = new THREE.TextureLoader();
    // the "now" frame is the base image; load the others
    Promise.all(frames.map((f, k) => (k === this.now ? Promise.resolve(null) : loader.loadAsync(f.url)))).then((l) => { if (this.key !== key) { for (const t of l) t?.dispose(); return; } this.tex = l; go(); }).catch(() => {});
  }

  /** Play or pause; playing again carries on from the frame shown. */
  setPlaying(on: boolean) {
    this.playing = on; if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    if (on && this.mat) this.schedule(STEP_MS); this.fire();
  }

  /** Show frame `k` (pauses the loop). */
  seek(k: number) {
    if (!this.mat || !this.frames.length) return;
    if (this.playing) this.setPlaying(false);
    this.show(Math.max(0, Math.min(this.frames.length - 1, Math.round(k))));
  }

  private show(k: number) {
    const mat = this.mat; if (!mat || !this.base) return;
    this.i = k; const t = k === this.now ? this.base : this.tex[k];
    if (t && this.mesh?.visible && !document.hidden) mat.uniforms.t.value = t;
    this.fire();
  }

  private schedule(ms: number) { this.timer = setTimeout(() => this.next(), ms); }
  private next() {
    if (!this.mat || !this.playing) return;
    const n = this.frames.length, k = this.i + 1 >= n ? 0 : this.i + 1;
    this.show(k);
    this.schedule(k === this.now || k === n - 1 ? HOLD_MS : STEP_MS);
  }
}

/** The one loop the page uses. */
export const radarLoop = new RadarLoop();
