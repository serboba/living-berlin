// The engine's live data without a server stream: polls Living Berlin's Worker (/api/feeds/<id>, /api/weather, ...)
// through the adapters in ./adapters/, and hands the Live store the same Delta snapshots Living Boston's SSE carried.
import type { CityEvent, Delta, Entity, EnvReading, SourceHealth, SourceRecord } from '../../../shared/model.ts';
import type { Live, LiveSource } from '../live/store.ts';
import type { AdapterOutput, Envelope, FeedAdapter } from './adapter.ts';

const mods = import.meta.glob<{ default: FeedAdapter | FeedAdapter[] }>(['./adapters/*.ts', '!./adapters/_*.ts'], { eager: true });
/** Every adapter in ./adapters/ (files starting with `_` are helpers). */
export const ADAPTERS: FeedAdapter[] = Object.keys(mods).sort().flatMap((k) => { const d = mods[k].default; return Array.isArray(d) ? d : d ? [d] : []; });

interface Slot {
  a: FeedAdapter;
  out: AdapterOutput | null;
  ents: Map<string, Entity>;
  evs: Map<string, CityEvent>;
  health: SourceHealth;
  polls: number;
  good: number;
  due: number;
  busy: boolean;
}

const sameEntity = (a: Entity, b: Entity) => a.t === b.t && a.lat === b.lat && a.lon === b.lon && a.alt === b.alt && a.label === b.label && JSON.stringify(a.props) === JSON.stringify(b.props);
const sameEvent = (a: CityEvent, b: CityEvent) => JSON.stringify(a) === JSON.stringify(b);

/** Distance in metres (equirectangular; fine at city scale). */
export const distM = (lat1: number, lon1: number, lat2: number, lon2: number) => { const k = Math.PI / 180, x = (lon2 - lon1) * k * Math.cos(((lat1 + lat2) / 2) * k), y = (lat2 - lat1) * k; return Math.hypot(x, y) * 6371e3; };

export class BerlinSource implements LiveSource {
  private live: Live | null = null;
  private slots: Slot[];
  /** Worker clock minus device clock (ms), from the Date header of API answers. */
  skew = 0;
  private lastAnswer = 0;

  constructor(adapters: FeedAdapter[] = ADAPTERS) {
    this.slots = adapters.map((a) => ({ a, out: null, ents: new Map(), evs: new Map(), polls: 0, good: 0, due: 0, busy: false, health: { id: a.id, state: 'starting', failures: 0, entities: 0, events: 0, intervalMs: a.intervalMs } }));
  }

  now() { return Date.now() + this.skew; }

  start(live: Live) {
    if (this.live) return;
    this.live = live;
    live.apply({ now: this.now(), health: this.slots.map((s) => s.health) }, true);
    // stagger the first polls a little so a page load is not one burst
    this.slots.forEach((s, i) => { s.due = Date.now() + i * 150; });
    setInterval(() => this.tick(), 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.tick(); });
    this.tick();
  }

  private tick() {
    const live = this.live!; const t = Date.now(), now = this.now();
    // a hidden tab polls nothing (the Worker's feeds are cached, but there is no one to show them to)
    if (!document.hidden) for (const s of this.slots) if (!s.busy && t >= s.due) void this.poll(s);
    const up: Entity[] = [], del: string[] = [], evDel: string[] = [], health: SourceHealth[] = [];
    for (const s of this.slots) {
      for (const [id, e] of s.ents) if (e.expires && e.expires < now) { s.ents.delete(id); del.push(id); }
      for (const [id, e] of s.evs) if (e.expires && e.expires < now) { s.evs.delete(id); evDel.push(id); }
      if (s.a.tick && s.out) {
        try { for (const e of s.a.tick({ now, last: s.out }) ?? []) { s.ents.set(e.id, e); up.push(e); } } catch (err) { console.warn(`[${s.a.id}] tick`, err); }
      }
      const h = s.health, staleAfter = s.a.staleAfterMs ?? Math.max(120e3, 3 * s.a.intervalMs);
      if (h.state === 'ok' && h.newestObservation && now - h.newestObservation > staleAfter) { h.state = 'stale'; health.push(h); }
    }
    if (up.length || del.length || evDel.length || health.length) live.apply({ now, up, del, evDel, health });
    live.setConnected(t - this.lastAnswer < 90e3);
  }

  private async get(url: string): Promise<Envelope | null> {
    try {
      const t0 = Date.now(), r = await fetch(url, { cache: 'no-store', headers: { accept: 'application/json' } }), t1 = Date.now();
      this.lastAnswer = t1;
      const d = Date.parse(r.headers.get('date') ?? '');
      // the Date header has one-second resolution: only correct offsets that clearly exceed it
      if (Number.isFinite(d)) { const off = d + 500 - (t0 + t1) / 2; this.skew = Math.abs(off) > 1500 ? off : 0; }
      if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return null;
      return (await r.json()) as Envelope;
    } catch {
      return null;
    }
  }

  private async poll(s: Slot) {
    s.busy = true; s.polls++;
    const h = s.health, t0 = Date.now();
    try {
      const feeds = await Promise.all(s.a.urls.map((u) => this.get(u)));
      const now = this.now();
      h.lastAttempt = now; h.latencyMs = Date.now() - t0;
      const errs = feeds.flatMap((f, i) => (f === null ? [`${s.a.urls[i]} did not answer`] : f.error ? [f.error] : []));
      const newest = Math.max(0, ...feeds.map((f) => f?.updated ?? 0));
      if (newest) h.newestObservation = newest;
      let out: AdapterOutput | undefined, mapErr: string | undefined;
      try { out = s.a.map(feeds, { now, last: s.out }); } catch (e) { mapErr = e instanceof Error ? e.message : String(e); console.warn(`[${s.a.id}]`, e); }
      if (out) { s.good++; h.lastSuccess = now; this.emit(s, out, now); }
      h.error = mapErr ?? (errs.length ? errs.join('; ') : undefined);
      h.failures = out ? 0 : h.failures + 1;
      // ok while at least one of its feeds is fresh (an adapter may fall back from one to another); the error still shows
      // A just-woken server answers `updated: null` without data or error for a few seconds: that is not a dead source,
      // so while the last good data is still within the adapter's staleness window the state stays as it was.
      const staleAfter = s.a.staleAfterMs ?? Math.max(120e3, 3 * s.a.intervalMs), recent = !!h.newestObservation && now - h.newestObservation < staleAfter;
      h.state = !out ? 'error' : feeds.some((f) => f && f.data != null && !f.stale) || (recent && !errs.length) ? 'ok' : 'stale';
      h.entities = s.ents.size; h.events = s.evs.size;
      this.live!.apply({ now, health: [h] });
    } finally {
      s.busy = false;
      // back off on failures (up to 5 min), never faster than the adapter's own interval
      s.due = Date.now() + Math.min(300e3, s.a.intervalMs * 2 ** Math.min(4, s.health.failures)) * (0.9 + Math.random() * 0.2);
    }
  }

  private emit(s: Slot, out: AdapterOutput, now: number) {
    const d: Delta = { now }, id = s.a.id;
    if (out.entities) {
      const up: Entity[] = [], keep = new Set<string>();
      for (const e of out.entities) { keep.add(e.id); const old = s.ents.get(e.id); if (!old || !sameEntity(old, e)) up.push(e); s.ents.set(e.id, e); }
      const del = [...s.ents.keys()].filter((k) => !keep.has(k)); for (const k of del) s.ents.delete(k);
      if (up.length) d.up = up; if (del.length) d.del = del;
    }
    if (out.events) {
      const ev: CityEvent[] = [], keep = new Set<string>();
      for (const e of out.events) { keep.add(e.id); const old = s.evs.get(e.id); if (!old || !sameEvent(old, e)) ev.push(e); s.evs.set(e.id, e); }
      const evDel = [...s.evs.keys()].filter((k) => !keep.has(k)); for (const k of evDel) s.evs.delete(k);
      if (ev.length) d.ev = ev; if (evDel.length) d.evDel = evDel;
    }
    if (out.env?.length) d.env = out.env.map((r): EnvReading => ({ key: r.key, value: r.value, t: r.t ?? now, source: id, basis: r.basis }));
    s.out = { entities: out.entities ?? s.out?.entities, events: out.events ?? s.out?.events, env: out.env ?? s.out?.env };
    this.live!.apply(d);
  }

  // ---- what Living Boston's server answered on request (/api/sources, /api/near) ----------------------------------

  /** The "Data sources" drawer: one record per adapter, with its live health, plus the baked city. */
  sources(): (SourceRecord & { health: SourceHealth | null; lastSuccess: number | null; reliability: number | null })[] {
    const base = { category: 'live', docs: null, dataType: 'JSON', coverage: 'Berlin', auth: 'none (through the Living Berlin Worker)', pricing: 'free', rateLimit: '', updateFrequency: '', observedLatency: null, license: '', class: 'live' as const, status: 'integrated' as const, tested: null, limitations: '' };
    const live = this.slots.map((s) => ({ ...base, provider: '', endpoint: s.a.urls.join(', '), updateFrequency: `polled every ${Math.round(s.a.intervalMs / 1000)} s`, ...s.a.record, id: s.a.id, name: s.a.record?.name ?? s.a.id, health: s.health, lastSuccess: s.health.lastSuccess ?? null, reliability: s.polls ? s.good / s.polls : null }));
    const baked = { ...base, id: 'city-bake', name: 'City model (buildings, ground, water, trees)', provider: 'OpenStreetMap contributors, Overture Maps Foundation, Mapzen/AWS Terrain Tiles', category: 'base', endpoint: '/city/', dataType: 'baked binary tiles', license: 'ODbL 1.0 (OpenStreetMap, Overture buildings); elevation: public domain / various open', class: 'static' as const, status: 'baked' as const, updateFrequency: 'weekly bake', health: null, lastSuccess: null, reliability: null };
    return [...live, baked];
  }

  /** Things near a point, from what the browser already holds (Living Boston asked its server: /api/near). */
  near(lat: number, lon: number, r: number) {
    const live = this.live; if (!live) return { entities: [], events: [] };
    const entities = [...live.entities.values()].map((e) => ({ ...e, d: Math.round(distM(lat, lon, e.lat, e.lon)) })).filter((e) => e.d <= r).sort((a, b) => a.d - b.d);
    const events = [...live.events.values()].flatMap((e) => (e.lat == null || e.lon == null ? [] : [{ ...e, d: Math.round(distM(lat, lon, e.lat, e.lon)) }])).filter((e) => e.d <= r).sort((a, b) => a.d - b.d);
    return { entities, events };
  }
}

/** The one source the page uses. */
export const berlin = new BerlinSource();
