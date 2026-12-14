import { cityFetch } from '../berlin/city-files.ts';
import * as THREE from 'three';
import { COMMON_FRAG, COMMON_VERT, U } from '../engine/env.ts';
import type { BuildingRecord } from './records.ts';

/**
 * The city to come: buildings that are approved or rising but not yet in the city's own model. A city may bake them as
 * /city/future/meta.json (the list) and /city/future/mesh.bin (one mesh for all of them, see the city's bake for the
 * layout). They are drawn plain, lit like everything else, with floor lines, so they read as proposals and not as built.
 */
export interface FutureModel { /** name */ n: string; /** 0 approved, 1 under construction */ s: number; /** box: x0, z0, x1, z1, base, top */ b: [number, number, number, number, number, number]; /** development project, as on a building's record */ p: NonNullable<BuildingRecord['d']> }
interface Meta { v: string; credit?: string; models: FutureModel[] }

const VERT = COMMON_VERT + /* glsl */ `
attribute float st; varying vec3 vW; varying float vS;
void main(){ vW=position; vS=st; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }`;
const FRAG = COMMON_FRAG + /* glsl */ `
varying vec3 vW; varying float vS;
void main(){
  vec3 N=normalize(cross(dFdx(vW),dFdy(vW))); if(dot(N,cameraPosition-vW)<0.) N=-N;
  vec3 alb=mix(vec3(.42,.60,.88),vec3(.88,.62,.34),vS);
  // a line at every floor on the walls, none on roofs
  float wall=1.-smoothstep(.6,.9,abs(N.y)), line=smoothstep(.42,.5,abs(fract(vW.y/3.6)-.5));
  alb*=1.-.22*wall*line;
  gl_FragColor=vec4(fog(lit(alb,N,vW,1.),vW,cameraPosition),1.);
}`;

export class Future {
  on = false; models: FutureModel[] = []; credit = ''; private meta: Meta | null = null; private mesh: THREE.Mesh | null = null; private loading: Promise<void> | null = null;
  constructor(private scene: THREE.Scene) {}

  /** Learn whether this city has any. */
  async load() { try { const r = await cityFetch('/city/future/meta.json', { priority: 'low' }); if (r.ok) { this.meta = (await r.json()) as Meta; this.models = this.meta.models; this.credit = this.meta.credit ?? ''; } } catch { /* a city without them */ } return this.models.length > 0; }

  async show(on: boolean) {
    this.on = on && this.models.length > 0; if (this.on && !this.mesh) await (this.loading ??= this.build());
    if (this.mesh) this.mesh.visible = this.on;
  }

  private async build() {
    try {
      const b = await (await cityFetch(`/city/future/mesh.bin?v=${this.meta!.v}`)).arrayBuffer(), dv = new DataView(b);
      if (dv.getUint32(0, true) !== 0x3246424c) throw new Error('not a future mesh');          // "LBF2"
      const nv = dv.getUint32(4, true), ni = dv.getUint32(8, true), g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b, 12, nv * 3), 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(b, 12 + nv * 12, ni), 1));
      // A float for each vertex, though a byte would hold it: a lone byte per vertex is a layout some graphics layers
      // convert again on every frame, and that once cost more than drawing the whole rest of the city.
      g.setAttribute('st', new THREE.BufferAttribute(new Float32Array(b, 12 + nv * 12 + ni * 4, nv), 1));
      this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { ...U }, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide })); this.mesh.frustumCulled = false; this.mesh.visible = this.on; this.scene.add(this.mesh);
    } catch { this.on = false; }
  }

  /** The model a ray meets first, by its box, and how far along the ray. */
  pick(ray: THREE.Ray): { m: FutureModel; dist: number } | null {
    if (!this.on) return null; let best: FutureModel | null = null, bt = Infinity; const o = ray.origin, d = ray.direction;
    for (const m of this.models) {
      const [x0, z0, x1, z1, y0, y1] = m.b; let lo = 0, hi = bt;
      for (const [a0, a1, oo, dd] of [[x0, x1, o.x, d.x], [y0, y1, o.y, d.y], [z0, z1, o.z, d.z]]) { const a = (a0 - oo) / dd, c = (a1 - oo) / dd; lo = Math.max(lo, Math.min(a, c)); hi = Math.min(hi, Math.max(a, c)); }
      if (lo <= hi && lo < bt) { bt = lo; best = m; }
    }
    return best ? { m: best, dist: bt } : null;
  }
}
