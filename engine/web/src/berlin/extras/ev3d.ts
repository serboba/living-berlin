// EV charging stations as glowing green energy bolts: one point sprite per station (a lightning bolt in a soft green
// halo that breathes slowly), drawn additively so they shine, brightest at night. They stay visible out to the whole
// city, where the layer's clickable glyphs (live/layers.ts, 'ev') have long faded; fast chargers glow bigger.
// The stations are the "EV charging" entities (berlin/adapters/charging.ts, source 'charging').
import * as THREE from 'three';
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Engine } from '../../engine/engine.ts';
import { layer } from '../../live/layers.ts';
import type { Live } from '../../live/store.ts';
import { focus } from '../transit/focus.ts';

/** Out to this many metres a pixel the bolts show (about the whole of Berlin on a laptop screen). */
const FAR = 40;

const VS = /* glsl */ `
attribute float aFast; uniform float uPx, uMpp, uT; varying float vFast; varying float vPulse;
void main(){
  vFast = aFast; vec4 mv = modelViewMatrix * vec4(position + vec3(0., 4. + uMpp * 9., 0.), 1.); gl_Position = projectionMatrix * mv;
  // bigger close up, a small spark from far away
  float s = mix(30., 8., smoothstep(1.5, 22., uMpp)) * (1. + .45 * aFast);
  vPulse = .82 + .18 * sin(uT * 2.2 + position.x * .013 + position.z * .017);
  gl_PointSize = s * uPx * vPulse;
}`;
const FS = /* glsl */ `
uniform float uA, uNight; varying float vFast; varying float vPulse;
// inside the bolt: a zigzag polygon in -1..1
float inside(vec2 p){
  vec2 v[6]; v[0]=vec2(.18,.95); v[1]=vec2(-.42,-.08); v[2]=vec2(-.04,-.08); v[3]=vec2(-.18,-.95); v[4]=vec2(.44,.12); v[5]=vec2(.05,.12);
  bool c = false; for (int i = 0, j = 5; i < 6; j = i++) { if (((v[i].y > p.y) != (v[j].y > p.y)) && (p.x < (v[j].x - v[i].x) * (p.y - v[i].y) / (v[j].y - v[i].y) + v[i].x)) c = !c; }
  return c ? 1. : 0.;
}
void main(){
  vec2 p = (gl_PointCoord - .5) * 2.; p.y = -p.y; float r = length(p); if (r > 1.) discard;
  float halo = exp(-r * r * 3.2) * (.55 + .35 * uNight), ring = smoothstep(.62, .58, r) * smoothstep(.5, .54, r) * .5;
  float bolt = inside(p * 1.9);
  vec3 green = mix(vec3(.13, .95, .45), vec3(.35, 1., .3), vFast);
  vec3 col = green * (halo + ring) + vec3(.92, 1., .7) * bolt;
  float a = max(max(halo, ring), bolt) * uA * vPulse;
  gl_FragColor = vec4(col * a, a);
}`;

export class EvGlow {
  private pts: THREE.Points; private mat: THREE.ShaderMaterial; private n = -1; private chk = 0; private ground = 0; private a = 0;
  constructor(private en: Engine, private live: Live) {
    this.mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: { uPx: { value: 1 }, uMpp: { value: 1 }, uT: { value: 0 }, uA: { value: 0 }, uNight: { value: 0 } } });
    this.pts = new THREE.Points(new THREE.BufferGeometry(), this.mat); this.pts.frustumCulled = false; this.pts.renderOrder = 43; this.pts.visible = false; en.scene.add(this.pts);
    en.onFrame.push((dt) => this.frame(dt));
  }
  private build() {
    const P: number[] = [], F: number[] = [];
    for (const e of this.live.entities.values()) {
      if (e.source !== 'charging') continue; const x = toX(e.lon), z = toZ(e.lat), kw = Number((e.props as any)?.charging?.kw) || 0;
      P.push(x, this.en.city.height(x, z) + 3, z); F.push(kw >= 50 ? 1 : 0);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aFast', new THREE.Float32BufferAttribute(F, 1));
    this.pts.geometry.dispose(); this.pts.geometry = g; this.n = F.length;
  }
  private frame(dt: number) {
    this.chk -= dt; const U = this.mat.uniforms, mpp = this.en.mpp, on = layer('ev').on;
    // (re)build when the stations arrive or change in number, and once more after the ground heights have loaded
    if (on && this.chk <= 0) { this.chk = 2; let c = 0; for (const e of this.live.entities.values()) if (e.source === 'charging') c++; if (c !== this.n || ++this.ground === 3) this.build(); }
    // a transit network view (U-Bahn only, …) greys the city out: the glows step aside with it
    const want = on && this.n > 0 && focus.get() === 'all' ? 1 - Math.max(0, Math.min(1, (mpp - FAR * 0.7) / (FAR * 0.3))) : 0;
    this.a += (want - this.a) * Math.min(1, dt * 4); this.pts.visible = this.a > 0.01;
    U.uA.value = this.a; U.uMpp.value = mpp; U.uT.value = performance.now() / 1000; U.uNight.value = this.en.night; U.uPx.value = Math.min(2, devicePixelRatio || 1);
  }
}
