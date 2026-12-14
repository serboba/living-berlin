import type { CityEvent, Delta, Entity, EnvReading, Observation, SourceHealth } from '../../../shared/model.ts';

type Fn = () => void;
/** What feeds the client mirror: started once, it calls live.apply() with deltas and live.setConnected(). */
export interface LiveSource { start(live: Live): void }
/** Client mirror of the live state, kept in step by a LiveSource (was: the server's Server-Sent Events). */
export class Live {
  entities = new Map<string, Entity>(); events = new Map<string, CityEvent>(); env = new Map<string, EnvReading>(); obs = new Map<string, Observation>(); health = new Map<string, SourceHealth>();
  skew = 0; connected = false; lastMsg = 0;
  onEntity: ((e: Entity, fresh: boolean) => void)[] = []; onDrop: ((id: string) => void)[] = []; onStatic: Fn[] = []; onEvents: ((added: CityEvent[], snapshot: boolean) => void)[] = []; onEnv: ((k: string) => void)[] = []; onObs: Fn[] = []; onState: Fn[] = []; onReset: Fn[] = [];
  // Living Berlin: no server stream. A LiveSource (web/src/berlin/source.ts) polls the Worker's /api endpoints and
  // hands over the same Delta snapshots the SSE stream carried.
  constructor(private source: LiveSource) {}
  now() { return Date.now() + this.skew; }
  get<T = any>(k: string): T | undefined { return this.env.get(k)?.value as T; }
  start() { this.lastMsg = Date.now(); this.source.start(this); }
  /** A source's delta: `snapshot` replaces everything (entities not in it are dropped). */
  apply(d: Delta, snapshot = false) { this.lastMsg = Date.now(); if (snapshot) this.snapshot(d); else this.delta(d, false); }
  setConnected(c: boolean) { this.state(c); }
  private state(c: boolean) { if (c !== this.connected) { this.connected = c; this.onState.forEach((f) => f()); } }
  private clock(t: number) { const s = t - Date.now(); this.skew = this.skew ? this.skew * 0.9 + s * 0.1 : s; }
  private snapshot(d: Delta) {
    const keep = new Set((d.up ?? []).map((e) => e.id)); for (const id of [...this.entities.keys()]) if (!keep.has(id)) { this.entities.delete(id); this.onDrop.forEach((f) => f(id)); }
    this.events.clear(); this.obs.clear(); this.env.clear(); this.lastMsg = Date.now(); this.delta(d, true);
  }
  private delta(d: Delta, snap: boolean) {
    this.clock(d.now); let st = false;
    for (const e of d.up ?? []) { this.entities.set(e.id, e); this.onEntity.forEach((f) => f(e, true)); st = true; }
    for (const p of d.patch ?? []) { const e = this.entities.get(p.id); if (!e) continue; for (const [k, v] of Object.entries(p)) if (v === null) delete (e as any)[k]; else (e as any)[k] = v; this.onEntity.forEach((f) => f(e, false)); if (p.props || p.lat !== undefined) st = true; }
    for (const id of d.del ?? []) { this.entities.delete(id); this.onDrop.forEach((f) => f(id)); st = true; }
    const added: CityEvent[] = []; for (const e of d.ev ?? []) { if (!this.events.has(e.id)) added.push(e); this.events.set(e.id, e); } for (const id of d.evDel ?? []) this.events.delete(id); if (d.ev || d.evDel || snap) this.onEvents.forEach((f) => f(added, snap));
    for (const r of d.env ?? []) { this.env.set(r.key, r); this.onEnv.forEach((f) => f(r.key)); }
    for (const o of d.obs ?? []) this.obs.set(o.id, o); for (const id of d.obsDel ?? []) this.obs.delete(id); if (d.obs || d.obsDel || snap) this.onObs.forEach((f) => f());
    for (const h of d.health ?? []) this.health.set(h.id, h); if (st) this.onStatic.forEach((f) => f());
  }
}
