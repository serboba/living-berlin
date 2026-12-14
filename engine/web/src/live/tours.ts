import { cityFetch } from '../berlin/city-files.ts';
import * as THREE from 'three';

/**
 * Guided tours a city may bake beside its tiles: /city/tours/tours.json. A tour is a list of stops, each with a place,
 * its text, and perhaps a recording and a picture, which stay with their maker and reach the page through the server
 * (/city/tours/audio/<tour>/<stop>.mp3 and /city/tours/img/<tour>/<stop>.jpg). While a tour runs, its route is drawn
 * from stop to stop over the city.
 */
export interface TourStop { /** name */ n: string; x: number; z: number; /** what to know */ t: string; /** the way to the next stop */ d?: string | null; /** has narration */ a?: string | null; /** more to read */ u?: string | null; /** picture: address, description, credit */ i?: [string, string, string] | null }
export interface Tour { id: string; title: string; about: string; minutes?: number[] | null; credit: string; stops: TourStop[] }

export class Tours {
  tours: Tour[] = []; current: Tour | null = null; at = 0; private line: THREE.Object3D | null = null;
  constructor(private scene: THREE.Scene, private height: (x: number, z: number) => number) {}

  async load() { try { const r = await cityFetch('/city/tours/tours.json', { priority: 'low' }); if (r.ok) this.tours = ((await r.json()) as { tours: Tour[] }).tours; } catch { /* a city without them */ } return this.tours.length > 0; }
  audio(t: Tour, i: number) { return t.stops[i]?.a ? `/city/tours/audio/${t.id}/${i}.mp3` : null; }
  image(t: Tour, i: number) { const p = t.stops[i]?.i; return p ? (/^https:\/\//.test(p[0]) ? p[0] : `/city/tours/img/${t.id}/${i}.jpg`) : null; }

  /** Begin a tour, or end the one running with null. */
  start(id: string | null) {
    if (this.line) { this.scene.remove(this.line); this.line.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose?.(); }); this.line = null; }
    this.current = this.tours.find((t) => t.id === id) ?? null; this.at = 0; const t = this.current; if (!t) return;
    // the route, stop to stop as the crow flies, cut every 30 m to follow the ground, and a dot at each stop
    const P: number[] = [], Q: number[] = [], s = t.stops;
    for (let i = 0; i + 1 < s.length; i++) { const k = Math.max(1, Math.ceil(Math.hypot(s[i + 1].x - s[i].x, s[i + 1].z - s[i].z) / 30)); for (let j = 0; j < k; j++) for (const f of [j / k, (j + 1) / k]) { const x = s[i].x + (s[i + 1].x - s[i].x) * f, z = s[i].z + (s[i + 1].z - s[i].z) * f; P.push(x, this.height(x, z) + 3, z); } }
    for (const q of s) Q.push(q.x, this.height(q.x, q.z) + 4, q.z);
    const g = new THREE.Group(), col = new THREE.Color('#f0c36a');
    const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(P, 3)), new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.95, depthTest: false })); l.renderOrder = 46; l.frustumCulled = false;
    const d = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(Q, 3)), new THREE.PointsMaterial({ color: col, size: 9, sizeAttenuation: false, transparent: true, opacity: 1, depthTest: false })); d.renderOrder = 47; d.frustumCulled = false;
    g.add(l, d); this.line = g; this.scene.add(g);
  }
}
