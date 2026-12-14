// Live public transport for the engine, from the classic app's transit Web Worker (web/src/transit/engine.worker.ts).
//
// The worker is reused as it is: it loads the weekly GTFS index (/data/transit-index.json.gz), polls GTFS-RT delays
// (/api/transit/rt) and BVG radar fixes (/api/feeds/bvg-radar) every 15 s, and answers `vehicles` with every trip
// running now, its position at t0 and t0 + 6 s, its delay, whether a live fix placed it, and the stretch of track under
// the train. This module asks for a snapshot every 5 s and turns it into engine entities (adapters/transit.ts).
//
// Smoothness: the engine's Fleet glides each vehicle from where it is drawn to its newest fix, along a Path when its
// `props.route` names one. Every vehicle gets its own Path here: the track the worker sent for it (tail of the train to
// where it will be at t0 + 6 s), registered in fleet.rail (trains, so multi-car consists bend along it) or fleet.bus.
// So vehicles follow the real GTFS shapes whether or not the bake has a shapes.json.
import type { Entity, EntityKind } from '../../../../shared/model.ts';
import { toX, toZ } from '../../../../shared/geo.ts';
import { Path, type Fleet } from '../../live/fleet.ts';
// the classic app's worker client: one Worker, promise API (read-only here)
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { consistFor, consistLength, kindLabel, type Mode, type VehicleRow } from '../../../../../shared/transit.ts';
import { MODE_BIT, stationName, type DeparturesResult } from '../../../../../shared/transit-search.ts';
import { focus } from './focus.ts';
import { delayColor } from './colors.ts';

/** How often the worker is asked for positions (the classic layer uses the same). */
export const POLL_MS = 5000;
/** A vehicle not refreshed for this long is dropped. Ended trips leave sooner: the adapter's 30 s full set drops
 *  whatever the newest snapshot lacks. This only covers a worker that is busy or slow (a loaded device). */
const KEEP_MS = 120e3;
/** Detail (next stop) of the selected vehicle is refreshed this often. */
const DETAIL_MS = 15e3;

/** GTFS mode → engine kind. S-Bahn trains are electric multiple units like the U-Bahn, so they share its model. */
const KIND: Record<Mode, EntityKind> = { ubahn: 'subway', sbahn: 'subway', tram: 'lightrail', bus: 'bus', ferry: 'ferry', rail: 'commuter' };
/** Labels: U2, S41, RE1 as they are; the rest with their mode. */
const label = (mode: Mode, name: string) => (mode === 'bus' ? `Bus ${name}` : mode === 'tram' ? `Tram ${name}` : mode === 'ferry' && !/^F/.test(name) ? `Ferry ${name}` : name);
/** Cars drawn by the engine (its subway car is 20 m, its trolley 21 m) for the real train length. */
function cars(mode: Mode, name: string): number {
  const L = consistLength(consistFor(mode, name));
  if (mode === 'tram') return L > 32 ? 2 : 1;
  return Math.max(1, Math.min(6, Math.round(L / 20)));
}

export interface RouteInfo { name: string; mode: Mode; color: string; line: string }
interface Snapshot {
  status: string; t0: number | null; t1: number | null; vehicles: VehicleRow[]; counts: Record<string, number>; withRealtime: number;
  tracks?: Float64Array; trackOff?: Int32Array; livePos?: Uint8Array;
  realtime?: { updated: number | null; stale: boolean; error: string | null; trips: number };
  live?: { t: number | null; positioned: number; stale: boolean } | null;
}
interface Detail { at: number; stop?: string; status?: string; to?: string }

export const delayText = (d: number | null | undefined) => d == null ? undefined : Math.abs(d) < 60 ? 'on time' : d > 0 ? `+${Math.round(d / 60)} min` : `${Math.round(-d / 60)} min early`;
/** "S-Bahn and U-Bahn station", "Tram stop", ... from a station's mode bits. */
function stationKick(m: number): string {
  const n = ([['sbahn', 'S-Bahn'], ['ubahn', 'U-Bahn'], ['rail', 'Regional rail'], ['ferry', 'Ferry']] as [Mode, string][]).filter(([k]) => m & MODE_BIT[k]).map(([, v]) => v);
  if (!n.length) return m & MODE_BIT.tram ? 'Tram stop' : 'Stop';
  return `${n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n[0]} ${n[0] === 'Ferry' ? 'pier' : 'station'}${m & MODE_BIT.tram ? ' and tram stop' : ''}`;
}
const distM = (lon0: number, lat0: number, lon1: number, lat1: number) => Math.hypot((lon1 - lon0) * 67_800, (lat1 - lat0) * 111_250);

class TransitFeed {
  /** Newest vehicles and stations as engine entities; `seq` counts new vehicle snapshots. */
  vehicles: Entity[] = []; stations: Entity[] = []; seq = 0; stationSeq = 0;
  status = 'loading'; error: string | null = null; counts: Record<string, number> = {}; live = 0; withRealtime = 0; lastSnap = 0;
  private routes: RouteInfo[] | null = null; private fleet: Fleet | null = null; private started = false; private busy = false;
  private paths = new Set<string>(); private heads = new Map<string, { path: Path; lat: number; lon: number }>(); private detail = new Map<string, Detail>(); private detailBusy = false;

  /** main.ts hands over the Fleet so each vehicle can carry its own track (see top of file), and the ground height:
   *  trains are drawn car by car at their track's height (buses follow the ground by themselves, y = -1). */
  bind(fleet: Fleet, height: (x: number, z: number) => number) { this.fleet = fleet; this.height = height; }
  private height: (x: number, z: number) => number = () => 0;
  /** The worker's route list (name, mode, line colour, line key), once the timetable is loaded. */
  get routeList(): readonly RouteInfo[] | null { return this.routes; }
  constructor() {
    // "colour by delay" (an option, see focus.ts): repaint the vehicles now, not at the next snapshot
    focus.onColorBy(() => { this.vehicles = this.vehicles.map((v) => ({ ...v, props: { ...v.props, color: this.paint(v.props.lineColor as string, v.props.delay as number | undefined, v.props.realtime === true) } })); this.seq++; });
  }
  /** A vehicle's drawn colour: its line colour, or its delay's colour when vehicles are coloured by delay. */
  private paint(line: string, delay: number | undefined, rt: boolean) { return focus.colorBy() === 'delay' ? delayColor(rt ? delay ?? 0 : null) : line; }

  start() {
    if (this.started) return; this.started = true;
    setInterval(() => { if (!document.hidden) void this.poll(); }, POLL_MS);
    setInterval(() => void this.focus(), 1000);
    void this.poll();
  }

  private async poll() {
    if (this.busy) return; this.busy = true;
    try {
      const d = (await transitApi.vehicles()) as Snapshot;
      this.status = d.status; this.error = (d as any).error ?? d.realtime?.error ?? null;
      if (d.status !== 'ready' || !d.t0 || !d.t1) return;
      if (!this.routes) { this.routes = (await transitApi.routes()).routes as RouteInfo[]; void this.loadStations(); }
      this.ingest(d);
    } catch (e) { this.error = String(e); } finally { this.busy = false; }
  }

  private ingest(d: Snapshot) {
    const R = this.routes!, heads = new Map<string, { path: Path; lat: number; lon: number }>(), t0 = d.t0! * 1000, dt = Math.max(1, d.t1! - d.t0!), out: Entity[] = [], seen = new Set<string>(), fl = this.fleet;
    let live = 0;
    d.vehicles.forEach((row, i) => {
      const [r, lon0, lat0, lon1, lat1, brg, delay, key] = row, ro = R[r]; if (!ro) return;
      const id = 'transit:' + key, isLive = !!d.livePos?.[i], kind = KIND[ro.mode]; if (isLive) live++;
      // its own track: the train's tail at t0 to its head at t1, as a Path in the engine's metric frame
      let route: string | undefined, lat = lat1, lon = lon1;
      if (fl && d.tracks && d.trackOff) {
        const o = d.trackOff[i], n = d.tracks[o + 2];
        if (n >= 2) {
          const p = new Float32Array(n * 4);
          const bus = ro.mode === 'bus';
          for (let k = 0; k < n; k++) { const j = o + 3 + k * 3, x = toX(d.tracks[j]), z = toZ(d.tracks[j + 1]); p[k * 4] = x; p[k * 4 + 1] = z; p[k * 4 + 2] = bus ? -1 : Math.max(0, this.height(x, z)) + 0.4; }
          route = 'vbb:' + key; seen.add(route);
          const prev = this.heads.get(key), raw = new Path(p), drawn = fl.tracks.get(id);
          // Never backwards: a newer delay or live fix can put the train behind where it was heading (by up to a few
          // hundred metres when a delay jumps). Gliding back would turn it around or snap it; it waits at its last
          // target on its last track instead, until the estimate passes it. Larger corrections are taken as they are.
          let hold = false, path = raw;
          if (prev) {
            const hx = p[(n - 1) * 4], hz = p[(n - 1) * 4 + 1], ex = toX(prev.lon) - hx, ez = toZ(prev.lat) - hz, gap = Math.hypot(ex, ez);
            let tx = 0, tz = 0; for (let k = n - 1; k > 0 && Math.hypot(tx, tz) < 1; k--) { tx = hx - p[(k - 1) * 4]; tz = hz - p[(k - 1) * 4 + 1]; }
            const tl = Math.hypot(tx, tz) || 1;
            hold = gap > 0.5 && gap < 400 && (ex * tx + ez * tz) / tl > gap * 0.5;
          }
          // Forward, the new track starts at the train's tail now. Where the train is still drawn behind that (it was
          // still gliding, or a live fix moved it on by more than a train length), keep the stretch of the last track
          // from where it is drawn, so it glides on along the rails instead of being snapped onto the new track.
          if (prev && !hold && drawn) {
            const L = prev.path, [sd, dd] = L.project(drawn.x, drawn.z), [st, dt] = L.project(p[0], p[1]);
            const to = dt < 4 ? st : L.len, from = Math.max(0, sd - 40); // off the last track: the new one starts beyond its end
            if (dd < 30 && (to > sd + 0.5 || dt >= 4)) {
              const q: number[] = [], o = { x: 0, y: 0, z: 0, tx: 0, tz: 0, u: 0 };
              L.at(from, o); q.push(o.x, o.z, o.y, 0);
              for (let k = 0; k < L.n; k++) if (L.s[k] > from + 0.1 && L.s[k] < to - 0.1) q.push(L.p[k * 4], L.p[k * 4 + 1], L.p[k * 4 + 2], 0);
              L.at(to, o); q.push(o.x, o.z, o.y, 0);
              const c = new Float32Array(q.length + p.length); c.set(q); c.set(p, q.length); path = new Path(c);
            }
          }
          if (hold) { lat = prev!.lat; lon = prev!.lon; heads.set(key, prev!); }
          else heads.set(key, { path, lat, lon });
          const use = hold ? prev!.path : path;
          if (ro.mode === 'bus') fl.bus[route] = [use];
          else fl.rail[route] = { color: ro.color, name: ro.name, type: ro.mode === 'ferry' ? 'ferry' : kind, lines: [use] };
        }
      }
      const det = this.detail.get(key);
      out.push({
        id, kind, source: 'transit', label: label(ro.mode, ro.name),
        // the position 6 s ahead: the Fleet glides there over about one poll interval, so what is drawn is about now
        lat, lon, heading: brg, speed: +(distM(lon0, lat0, lon1, lat1) / dt).toFixed(1),
        t: t0, expires: t0 + KEEP_MS,
        basis: isLive ? 'observed' : delay != null ? 'estimated' : 'scheduled',
        props: Object.fromEntries(Object.entries({
          route: route ?? ro.line, line: ro.name, lineKey: ro.line, mode: ro.mode, modeName: kindLabel(ro.mode, ro.name), color: this.paint(ro.color, delay ?? undefined, isLive || delay != null), lineColor: ro.color, realtime: isLive || delay != null,
          to: det?.to, stop: det?.stop, status: det?.status, delay: delay ?? undefined, delayText: delayText(delay),
          position: isLive ? 'live GPS fix (BVG), carried forward on the timetable' : delay != null ? 'timetable with live delay' : 'timetable only',
          cars: cars(ro.mode, ro.name), trip: key, artic: ro.mode === 'bus' && /^(M|X)\d/.test(ro.name) ? 1 : undefined,
        }).filter(([, v]) => v !== undefined && v !== null)),
      });
    });
    // tracks of vehicles that are gone
    if (fl) for (const k of this.paths) if (!seen.has(k)) { delete fl.rail[k]; delete fl.bus[k]; }
    this.paths = seen; this.heads = heads;
    this.vehicles = out; this.counts = d.counts; this.live = live; this.withRealtime = d.withRealtime; this.lastSnap = t0; this.seq++;
  }

  /**
   * The vehicles as the Live store gets them, stamped with the time they are handed over (`now`). The Fleet times each
   * glide by the spacing of these stamps, so stamping on hand-over (not at the worker's t0) makes that spacing what the
   * Fleet actually sees, worker delays and the adapter's one-second tick included: no pause before each new fix.
   */
  out(now: number): Entity[] {
    if (this.stampedSeq !== this.seq) { this.stampedSeq = this.seq; this.vehicles = this.vehicles.map((v) => ({ ...v, t: now, expires: now + KEEP_MS })); }
    return this.vehicles;
  }
  private stampedSeq = -1;
  /** Entities changed outside a snapshot (the selected vehicle's next stop): handed over once by the adapter. */
  extra: Entity[] = [];

  /** Headsign and next stop of the selected vehicle (the snapshot rows don't carry them). */
  private async focus() {
    const sel = this.fleet?.selected; if (!sel?.startsWith('transit:') || this.detailBusy) return;
    const key = sel.slice(8), old = this.detail.get(key); if (old && Date.now() - old.at < DETAIL_MS) return;
    this.detailBusy = true;
    try {
      const d = await transitApi.trip(key); if (!d) return;
      const s = d.stops[d.next], now = Date.now() / 1000, at = s && (s.p ?? s.t) <= now;
      this.detail.set(key, { at: Date.now(), to: stationName(d.headsign), stop: s && stationName(s.name), status: at ? 'STOPPED_AT' : 'IN_TRANSIT_TO' });
      if (this.detail.size > 50) this.detail.delete(this.detail.keys().next().value!);
      // show it now, not at the next snapshot
      const i = this.vehicles.findIndex((v) => v.id === sel), det = this.detail.get(key)!;
      if (i >= 0) { const e = this.vehicles[i]; this.vehicles = this.vehicles.slice(); this.vehicles[i] = { ...e, props: { ...e.props, to: det.to, stop: det.stop, status: det.status } }; this.extra.push(this.vehicles[i]); }
    } catch { /* next time */ } finally { this.detailBusy = false; }
  }

  /** Stations served by rail, tram or ferry, with their lines (from the worker's line views). */
  private async loadStations() {
    try {
      const st = await transitApi.stations(); if (!st) return;
      const want = MODE_BIT.ubahn | MODE_BIT.sbahn | MODE_BIT.tram | MODE_BIT.rail | MODE_BIT.ferry;
      const lines = new Map<number, { name: string; color: string; mode: Mode }[]>();
      const keys = [...new Map(this.routes!.filter((r) => r.mode !== 'bus').map((r) => [r.line, r])).values()];
      const order: Record<Mode, number> = { sbahn: 0, ubahn: 1, rail: 2, tram: 3, ferry: 4, bus: 5 };
      const make = () => {
        const out: Entity[] = [], now = Date.now();
        st.id.forEach((id, i) => {
          if (!(st.modes[i] & want)) return;
          const ls = (lines.get(id) ?? []).sort((a, b) => order[a.mode] - order[b.mode] || a.name.localeCompare(b.name, 'de', { numeric: true }));
          out.push({ id: 'transit-station:' + id, kind: 'station', source: 'transit', label: st.name[i], lat: st.lat[i], lon: st.lon[i], t: now, basis: 'observed',
            props: { stopId: 'vbb:' + id, station: id, modes: st.modes[i], kick: stationKick(st.modes[i]), names: ls.map((l) => l.name), colors: ls.map((l) => l.color), color: ls[0]?.color ?? '#3a3f45' } });
        });
        this.stations = out; this.stationSeq++;
      };
      make();
      // which lines call where: one line view at a time, so vehicle snapshots are never held up for long
      for (const r of keys) {
        // let vehicle snapshots through between line views (the worker answers one request at a time)
        await new Promise((ok) => setTimeout(ok, 200));
        const l = await transitApi.line(r.line).catch(() => null); if (!l) continue;
        const ids = new Set(l.directions.flatMap((d) => d.stops.map((s) => s.station)));
        for (const id of ids) { const a = lines.get(id) ?? []; if (!a.some((x) => x.name === r.name)) a.push({ name: r.name, color: r.color, mode: r.mode }); lines.set(id, a); }
      }
      make();
    } catch (e) { console.warn('[transit] stations', e); }
  }

  /** Departures board for a station (the engine's card asks /api/predictions in Living Boston). */
  async departures(stopId: string) {
    const id = Number(stopId); if (!Number.isInteger(id)) return null;
    const d: DeparturesResult | null = await transitApi.departures(id, 12, 3600).catch(() => null); if (!d) return null;
    const now = Date.now() / 1000;
    return d.departures.map((x) => {
      const t = x.p ?? x.t, late = x.delay != null && x.delay >= 60;
      return { vehicleId: x.running ? 'transit:' + x.key : undefined, trip: x.key, running: x.running, route: x.line.name, color: x.line.color, headsign: `${x.line.name}  ${stationName(x.headsign)}`, t: t * 1000, minutes: Math.max(0, Math.floor((t - now) / 60)), basis: x.p != null ? 'predicted' : 'scheduled', status: x.canceled ? 'cancelled' : late ? delayText(x.delay) : undefined };
    });
  }
}

export const transit = new TransitFeed();
