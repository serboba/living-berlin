// Divided Berlin on the ground (the classic app's wall-sectors.ts): the four sectors of 1945–1990 as flat, muted fills
// under the buildings, with a thin border per sector and faint old-borough lines. The polygons are painted into one
// canvas over the city (about 20 m a pixel) and laid on the terrain as a draped grid, drawn just over the ground and
// under everything standing on it, the way live/pastmaps.ts lays old maps.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { toX, toZ } from '../../../../shared/geo.ts';
import { U } from '../../engine/env.ts';
import type { Engine } from '../../engine/engine.ts';
import type { DividedData, SectorId } from './types.ts';

export const SECTOR_RGB: Record<SectorId, [number, number, number]> = { us: [86, 128, 196], uk: [86, 160, 112], fr: [150, 112, 196], su: [196, 92, 74] };
const B = { w: 13.05, s: 52.32, e: 13.78, n: 52.69 }, SEG = 160, PX = 2048;

export class Sectors3D {
  group = new THREE.Group(); private mesh: THREE.Mesh | null = null; private mat: THREE.ShaderMaterial;
  constructor(private en: Engine) {
    this.mat = new THREE.ShaderMaterial({ uniforms: { ...U, t: { value: null as THREE.Texture | null } }, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40,
      vertexShader: 'varying vec2 vU; void main(){ vU=uv; gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.); }',
      fragmentShader: 'precision highp float; uniform sampler2D t; uniform float uNight; varying vec2 vU; void main(){ vec4 c=texture2D(t,vU); gl_FragColor=vec4(c.rgb*mix(1.,1.5,uNight),c.a*mix(.85,.7,uNight)); }' });
    this.group.renderOrder = 2; en.scene.add(this.group); this.group.visible = false;
  }

  setData(d: DividedData) {
    // ---- the fills and borders, painted in lon/lat (equirectangular is fine over 40 km)
    const cv = document.createElement('canvas'); cv.width = cv.height = PX; const g = cv.getContext('2d')!;
    const X = (lon: number) => ((lon - B.w) / (B.e - B.w)) * PX, Y = (lat: number) => ((B.n - lat) / (B.n - B.s)) * PX;
    const path = (poly: number[][]) => { g.beginPath(); for (const r of poly) { for (let i = 0; i + 1 < r.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, X(r[i]), Y(r[i + 1])); g.closePath(); } };
    for (const s of d.sectors) { const [r, gg, b] = SECTOR_RGB[s.id]; g.fillStyle = `rgba(${r},${gg},${b},0.42)`; for (const p of s.polygons) { path(p); g.fill('evenodd'); } }
    g.lineWidth = 1.2; g.strokeStyle = 'rgba(255,255,255,0.28)'; for (const o of d.districts) for (const p of o.polygons) { path(p); g.stroke(); }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter;
    this.mat.uniforms.t.value?.dispose(); this.mat.uniforms.t.value = tex;
    // ---- the drape: a grid over the box, at the ground
    if (!this.mesh) {
      const P: number[] = [], UV: number[] = [], I: number[] = [];
      for (let j = 0; j <= SEG; j++) for (let i = 0; i <= SEG; i++) { const lon = B.w + ((B.e - B.w) * i) / SEG, lat = B.n - ((B.n - B.s) * j) / SEG, x = toX(lon), z = toZ(lat); P.push(x, Math.max(0, this.en.city.height(x, z)) + 0.8, z); UV.push(i / SEG, 1 - j / SEG); }
      for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) { const a = j * (SEG + 1) + i, b = a + 1, c = a + SEG + 1, e = c + 1; I.push(a, c, b, b, c, e); }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); geo.setIndex(I);
      this.mesh = new THREE.Mesh(geo, this.mat); this.mesh.renderOrder = 2; this.mesh.frustumCulled = false; this.group.add(this.mesh);
    }
    // the sector borders as lines that follow the ground
    for (const c of [...this.group.children]) if (c !== this.mesh) { this.group.remove(c); (c as LineSegments2).geometry.dispose(); ((c as LineSegments2).material as THREE.Material).dispose(); }
    for (const s of d.sectors) {
      const pos: number[] = [];
      for (const p of s.polygons) for (const r of p) for (let i = 0; i + 3 < r.length; i += 2) { const x0 = toX(r[i]), z0 = toZ(r[i + 1]), x1 = toX(r[i + 2]), z1 = toZ(r[i + 3]), k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 60)); for (let j = 0; j < k; j++) for (const f of [j / k, (j + 1) / k]) { const x = x0 + (x1 - x0) * f, z = z0 + (z1 - z0) * f; pos.push(x, Math.max(0, this.en.city.height(x, z)) + 2, z); } }
      const [r, gg, b] = SECTOR_RGB[s.id], m = new LineSegments2(new LineSegmentsGeometry().setPositions(pos), new LineMaterial({ color: new THREE.Color(r / 255, gg / 255, b / 255).multiplyScalar(1.25), linewidth: 2, transparent: true, opacity: 0.9, depthWrite: false }));
      m.frustumCulled = false; m.renderOrder = 32; this.group.add(m);
    }
  }
}
