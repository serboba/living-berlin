// What the extras draw in 3D: the viewpoints (a warm beam up to each viewing height, the classic map's
// layers/feeds/viewpoints.ts) with a ray toward the sunset from the selected one, and Dott's e-scooter parking zones
// (the classic map's layers/feeds/sharing.ts "no parking" floors: strict no-parking red, hubs-only amber), fetched the
// first time the view is close enough to show them.
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { VIEWPOINTS, type Viewpoint } from '../../../../../shared/tours.ts';
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Engine } from '../../engine/engine.ts';
import { layer } from '../../live/layers.ts';
import { nextSunset } from './sun.ts';

const beamH = (v: Viewpoint) => Math.max(60, v.eyeM);

export class Viewpoints3D {
  private beams: LineSegments2; private ray: LineSegments2; private rayFor = ''; private rayT = 0; selected: Viewpoint | null = null;
  constructor(private en: Engine) {
    const P: number[] = [];
    for (const v of VIEWPOINTS) { const x = toX(v.lon), z = toZ(v.lat), y = en.city.height(x, z); P.push(x, y, z, x, y + beamH(v), z); }
    this.beams = new LineSegments2(new LineSegmentsGeometry().setPositions(P), new LineMaterial({ color: 0xffb266, linewidth: 2.4, transparent: true, opacity: 0.85, depthWrite: false }));
    this.ray = new LineSegments2(new LineSegmentsGeometry().setPositions([0, 0, 0, 1, 0, 0]), new LineMaterial({ color: 0xffc46b, linewidth: 3, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, dashed: false }));
    for (const o of [this.beams, this.ray]) { o.frustumCulled = false; o.renderOrder = 44; en.scene.add(o); }
    this.ray.visible = false;
  }
  /** The beams' heights follow the ground once its heights have loaded. */
  private ground = 0;
  update(selectedId: string | null) {
    const on = layer('viewpoints').on; this.beams.visible = on;
    if (++this.ground === 120) { const P: number[] = []; for (const v of VIEWPOINTS) { const x = toX(v.lon), z = toZ(v.lat), y = this.en.city.height(x, z); P.push(x, y, z, x, y + beamH(v), z); } this.beams.geometry.setPositions(P); }
    const v = selectedId?.startsWith('viewpoints:') ? VIEWPOINTS.find((q) => 'viewpoints:' + q.id === selectedId) ?? null : null; this.selected = v;
    this.ray.visible = !!v;
    if (!v) return;
    // the ray from the viewing height toward where the sun sets next, 4 km long, recomputed every minute
    if (this.rayFor !== v.id || performance.now() - this.rayT > 60e3) {
      this.rayFor = v.id; this.rayT = performance.now(); const s = nextSunset(Date.now(), v.lat, v.lon); if (!s) { this.ray.visible = false; return; }
      const x = toX(v.lon), z = toZ(v.lat), y = this.en.city.height(x, z) + v.eyeM, a = (s.azimuth * Math.PI) / 180, L = 4000;
      this.ray.geometry.setPositions([x, y, z, x + Math.sin(a) * L, y, z - Math.cos(a) * L]);
    }
  }
}

interface ZoneData { noParking: number[][][]; hubsOnly: number[][][]; noRideThrough: number; lastUpdated: number }

export class Zones3D {
  private group = new THREE.Group(); private state: 'none' | 'loading' | 'ready' = 'none'; private at = 0; count = { noParking: 0, hubsOnly: 0 };
  constructor(private en: Engine) { this.group.visible = false; this.group.renderOrder = 3; en.scene.add(this.group); }
  update() {
    const want = layer('zones').on && this.en.mpp < layer('zones').far;
    if (want && ((this.state === 'none' && Date.now() - this.at > 60e3) || (this.state === 'ready' && Date.now() - this.at > 6 * 3600e3))) void this.load();
    this.group.visible = want && this.state === 'ready';
  }
  private async load() {
    this.state = 'loading';
    try {
      const r = await fetch('/api/feeds/dott-zones', { headers: { accept: 'application/json' } }); const j = (await r.json()) as { data: ZoneData | null };
      if (!j.data) throw new Error('no zones');
      for (const c of [...this.group.children]) { this.group.remove(c); (c as THREE.Mesh).geometry.dispose(); }
      this.add(j.data.hubsOnly, 0xe0a030, 0.16); this.add(j.data.noParking, 0xd0505a, 0.3);
      this.count = { noParking: j.data.noParking.length, hubsOnly: j.data.hubsOnly.length }; this.state = 'ready'; this.at = Date.now();
    } catch { this.state = 'none'; this.at = Date.now(); }
  }
  /** Polygons (rings of flat lon, lat pairs) as one floor mesh a little above the ground, and their outlines. */
  private add(polys: number[][][], color: number, alpha: number) {
    const P: number[] = [], I: number[] = [], E: number[] = [], h = (x: number, z: number) => this.en.city.height(x, z) + 1.2;
    for (const rings of polys) {
      const pts = rings.map((r) => { const o: THREE.Vector2[] = []; for (let i = 0; i + 1 < r.length; i += 2) o.push(new THREE.Vector2(toX(r[i]), toZ(r[i + 1]))); if (o.length > 1 && o[0].equals(o[o.length - 1])) o.pop(); return o; }).filter((o) => o.length >= 3);
      if (!pts.length) continue;
      const tri = THREE.ShapeUtils.triangulateShape(pts[0], pts.slice(1)), flat = pts.flat(), base = P.length / 3;
      for (const p of flat) P.push(p.x, h(p.x, p.y), p.y);
      for (const t of tri) I.push(base + t[0], base + t[1], base + t[2]);
      for (const o of pts) for (let i = 0; i < o.length; i++) { const a = o[i], b = o[(i + 1) % o.length]; E.push(a.x, h(a.x, a.y) + 0.3, a.y, b.x, h(b.x, b.y) + 0.3, b.y); }
    }
    if (!P.length) return;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: alpha, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(E, 3)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: Math.min(1, alpha * 2.6), depthWrite: false }));
    for (const o of [m, l]) { o.frustumCulled = false; o.renderOrder = 3; this.group.add(o); }
  }
}
