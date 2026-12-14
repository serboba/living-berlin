// Plays the radar drape's recent frames as a short loop. The engine itself drapes one image (main.ts radar(): the
// env reading `radar` {url, bounds}); when that reading also carries `frames` (the last hour, oldest first, each a
// data URL over the same bounds), this swaps them through the drape's texture: about half a second each, then a
// longer hold on the newest, which is the image main.ts loaded. stop() puts that image back.
import * as THREE from 'three';

export interface RadarFrame { t: number; url: string }

const STEP_MS = 450, HOLD_MS = 2600;

export class RadarLoop {
  private key = ''; private tex: THREE.Texture[] = []; private timer: ReturnType<typeof setTimeout> | undefined; private base: THREE.Texture | null = null; private mat: THREE.ShaderMaterial | null = null; private i = 0;

  /** Stops the loop and leaves the drape on the image main.ts loaded. */
  stop() {
    if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    if (this.mat && this.base) this.mat.uniforms.t.value = this.base;
    this.mat = null; this.base = null;
  }

  /** Starts looping `frames` on the drape `mesh`, whose texture is the newest frame. */
  play(mesh: THREE.Mesh, frames: RadarFrame[] | undefined) {
    this.stop();
    if (!frames || frames.length < 2) return;
    const mat = mesh.material as THREE.ShaderMaterial;
    this.mat = mat; this.base = mat.uniforms.t.value;
    const key = frames.map((f) => f.t).join(',') + frames.length;
    const go = () => { if (this.mat !== mat) return; this.i = 0; this.next(mesh); };
    if (key === this.key) { go(); return; }
    for (const t of this.tex) t.dispose(); this.tex = []; this.key = key;
    const loader = new THREE.TextureLoader();
    // the newest frame is the base image; load the others
    Promise.all(frames.slice(0, -1).map((f) => loader.loadAsync(f.url))).then((l) => { if (this.key !== key) { for (const t of l) t.dispose(); return; } this.tex = l; go(); }).catch(() => {});
  }

  private next(mesh: THREE.Mesh) {
    const mat = this.mat; if (!mat || !this.base) return;
    const n = this.tex.length, last = this.i >= n;
    if (mesh.visible && !document.hidden) mat.uniforms.t.value = last ? this.base : this.tex[this.i];
    this.i = last ? 0 : this.i + 1;
    this.timer = setTimeout(() => this.next(mesh), last ? HOLD_MS : STEP_MS);
  }
}

/** The one loop the page uses. */
export const radarLoop = new RadarLoop();
