import * as THREE from 'three';
import type { Engine } from '../engine/engine.ts';
import { h } from './dom.ts';

export interface Place { n: string; x: number; z: number; rank: number; cls: string; lo: number; hi: number; pad?: number }
/** Cartographic lettering: a small pool of DOM labels placed by priority with collision avoidance. */
export class Labels {
  el = h('div', { class: 'labels', 'aria-hidden': 'true' }); private pool: { e: HTMLDivElement; id: string; a: number }[] = []; private list: Place[] = []; on = true; private tick = 0; private cur = new Map<string, HTMLDivElement>(); private widths = new Map<string, number>();
  constructor(private en: Engine) {}
  private base: Place[] = []; private more = new Map<string, Place[]>();
  set(list: Place[]) { this.base = list; this.merge(); }
  /** Labels a layer adds beside the city's own, kept under a key (a new list for the key replaces the old one). */
  add(key: string, list: Place[]) { this.more.set(key, list); this.merge(); }
  private merge() { this.list = [...this.base, ...[...this.more.values()].flat()].sort((a, b) => a.rank - b.rank); }
  update() {
    const place0 = (this.tick + 1) % 6 === 0; const W = this.en.canvas.clientWidth, H = this.en.canvas.clientHeight, cam = this.en.rig.cam, v = new THREE.Vector3(), mpp = this.en.mpp; this.el.style.opacity = this.on ? '1' : '0'; if (!this.on) return; const place = ++this.tick % 6 === 0, keep = new Set<string>(); const taken: [number, number, number, number][] = [[0, 0, 330, 100], [W - 250, 0, W, 66]]; if (!document.body.classList.contains('ambient')) { for (const s of ['.feedbox', '.panel', '.drawer']) { const e = document.querySelector(s) as HTMLElement | null; if (e && !e.hidden && place0) { const r = e.getBoundingClientRect(); taken.push([r.left, r.top, r.right, r.bottom]); } } }
    const pos = (p: Place) => { v.set(p.x, Math.max(0, this.en.city.height(p.x, p.z)) + (p.pad ?? 0), p.z); if (v.distanceTo(cam.position) > this.en.rig.pose.dist * 2.1) return null; v.project(cam); return v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05 ? null : ([((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H] as const); };
    if (place) { let n = 0; for (const p of this.list) { if (n > 44) break; if (mpp < p.lo || mpp > p.hi) continue; const q = pos(p); if (!q) continue; if (p.cls === 'mark' && this.en.city.occluded(cam.position, v.set(p.x, Math.max(0, this.en.city.height(p.x, p.z)) + (p.pad ?? 0), p.z), p.n)) continue; const id = p.n + p.cls + p.x, w = (this.widths.get(id) ?? p.n.length * 7) / 2 + 12, hh = 11, b: [number, number, number, number] = [q[0] - w, q[1] - hh, q[0] + w, q[1] + hh]; if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue; taken.push(b); keep.add(id); n++; let e = this.cur.get(id); if (!e) { e = h('div', { class: 'lb ' + p.cls }, p.n); (e as any).p = p; this.cur.set(id, e); this.el.append(e); this.widths.set(id, e.offsetWidth); requestAnimationFrame(() => e!.classList.add('in')); } else e.classList.add('in'); } for (const [id, e] of this.cur) if (!keep.has(id)) { e.classList.remove('in'); if (!(e as any).dead) { (e as any).dead = 1; setTimeout(() => { (e as any).dead = 0; if (!e.classList.contains('in')) { e.remove(); this.cur.delete(id); } }, 450); } } }
    for (const e of this.cur.values()) { const q = pos((e as any).p); if (q) e.style.transform = `translate(${q[0].toFixed(1)}px,${q[1].toFixed(1)}px) translate(-50%,-50%)`; else e.classList.remove('in'); }
  }
}
