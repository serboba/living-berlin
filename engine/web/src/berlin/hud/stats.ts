// What each engine layer holds right now: a one-line summary, figures, a legend and how fresh its feed is. Computed
// from the Live store in one pass, about once a second, for the layer dock, the mode rail and the vehicle cards.
import type { Entity, SourceHealth } from '../../../../shared/model.ts';
import type { Live } from '../../live/store.ts';
import { LAYERS, layerOfEntity, layerOfEvent, type Layer } from '../../live/layers.ts';
import { transit } from '../transit/feed.ts';
import type { Mode } from '../../../../../shared/transit.ts';
import { MODE_NAME, MODE_SWATCH, fmtN, plural } from './util.ts';

export type Group = 'Move' | 'City' | 'Nature' | 'Sky';
export const GROUPS: Group[] = ['Move', 'City', 'Nature', 'Sky'];
const GROUP: Record<string, Group> = {
  rail: 'Move', commuter: 'Move', bus: 'Move', sea: 'Move', bikes: 'Move', stations: 'Move', transitalerts: 'Move', traffic: 'Move', speed: 'Move', roads: 'Move', construction: 'Move', ev: 'Move', counters: 'Move', crashes: 'Move', zones: 'Move',
  air: 'Sky', sky: 'Sky', weatheralerts: 'Sky', clouds: 'Sky', radar: 'Sky', cameras: 'Sky',
  buoys: 'Nature', 'air-sensors': 'Nature', wildlife: 'Nature', groundwater: 'Nature', marine: 'Nature',
};
export const groupOf = (l: Layer): Group => GROUP[l.id] ?? 'City';
/** The feeds (adapter ids) behind a layer, for its freshness when it holds nothing yet. A layer listed here is offered
 *  even while empty; others appear once they have something to show (Living Boston's layers Berlin has no feed for stay out). */
const SOURCES: Record<string, string[]> = {
  rail: ['transit'], commuter: ['transit'], bus: ['transit'], sea: ['transit'], stations: ['transit'], air: ['aircraft'],
  bikes: ['bikes', 'callabike', 'scooters'], clouds: ['weather'], radar: ['radar'], weatheralerts: ['warnings'], speed: ['traffic'],
  roads: ['roadworks'], construction: ['roadworks'], buoys: ['rivers'], markets: ['markets'], landmarks: ['landmarks'], museums: ['museums'],
  food: ['food'], viewpoints: ['viewpoints'], zones: ['scooters'], wall: ['wall'], wallpieces: ['wallpieces'], divided: ['divided'], sky: ['space'], 'air-sensors': ['air'], traffic: [],
};
/** Layers that are not data. */
const SIMULATED = new Set(['traffic']);

export type Status = 'live' | 'stale' | 'error' | 'waiting' | 'simulated';
export interface LegendItem { color: string; label: string; count?: number }
export interface LayerInfo {
  layer: Layer; group: Group; n: number; summary: string; legend: LegendItem[]; status: Status; updated: number | null; error: string | null; sources: string[];
}
export interface ModeCounts { counts: Record<string, number>; bikes: number; scooters: number }

const MODES_OF: Record<string, Mode[]> = { rail: ['ubahn', 'sbahn', 'tram'], commuter: ['rail'], bus: ['bus'], sea: ['ferry'] };
const NOUN: Record<Mode, [string, string]> = { ubahn: ['U-Bahn train', 'U-Bahn trains'], sbahn: ['S-Bahn train', 'S-Bahn trains'], tram: ['tram', 'trams'], bus: ['bus', 'buses'], rail: ['regional train', 'regional trains'], ferry: ['ferry', 'ferries'] };
const LAYER_NOUN: Record<string, [string, string]> = {
  rail: ['train or tram', 'trains & trams'], stations: ['station', 'stations'], buoys: ['gauge', 'gauges'], roads: ['closure or incident', 'closures & incidents'], construction: ['roadworks site', 'roadworks sites'],
  markets: ['market', 'markets'], landmarks: ['landmark', 'landmarks'], museums: ['museum', 'museums'], food: ['place', 'places'], wall: ['marker', 'markers'], wallpieces: ['surviving piece', 'surviving pieces'],
  divided: ['place', 'places'], viewpoints: ['viewpoint', 'viewpoints'], sky: ['pass', 'passes'], weatheralerts: ['warning', 'warnings'], 'air-sensors': ['station', 'stations'], transitalerts: ['alert', 'alerts'], cameras: ['webcam', 'webcams'],
};

/** Punctuality of a set of vehicles: share within a minute of the timetable, among those with live delays. */
export function punctuality(vs: Entity[]): { n: number; live: number; onTime: number; warn: number; bad: number; pct: number | null } {
  let live = 0, onTime = 0, warn = 0, bad = 0;
  for (const v of vs) { const d = v.props.delay; if (typeof d !== 'number') continue; live++; if (Math.abs(d) < 60) onTime++; if (d >= 300) bad++; else if (d >= 120) warn++; }
  return { n: vs.length, live, onTime, warn, bad, pct: live ? Math.round((onTime / live) * 100) : null };
}

function freshness(srcs: string[], health: Map<string, SourceHealth>): { status: Status; updated: number | null; error: string | null } {
  const hs = srcs.map((s) => health.get(s)).filter((x): x is SourceHealth => !!x);
  if (!hs.length) return { status: 'waiting', updated: null, error: null };
  const updated = Math.max(0, ...hs.map((x) => x.newestObservation ?? x.lastSuccess ?? 0)) || null;
  const ok = hs.some((x) => x.state === 'ok'), err = hs.find((x) => x.error)?.error ?? null;
  if (ok) return { status: hs.some((x) => x.state === 'error' || x.state === 'stale') ? 'stale' : 'live', updated, error: err };
  if (hs.every((x) => x.state === 'starting')) return { status: 'waiting', updated, error: null };
  if (hs.some((x) => x.state === 'stale')) return { status: 'stale', updated, error: err };
  return { status: updated ? 'stale' : 'error', updated, error: err ?? 'Feed unreachable, retrying' };
}

/** Layers seen holding something this visit (so a layer does not vanish from the dock when its feed empties). */
const seen = new Set<string>();

export function layerInfo(live: Live): { layers: LayerInfo[]; modes: ModeCounts } {
  const by = new Map<string, Entity[]>(), evN = new Map<string, number>(), src = new Map<string, Map<string, number>>();
  const note = (l: Layer, s: string) => { let m = src.get(l.id); if (!m) src.set(l.id, (m = new Map())); m.set(s, (m.get(s) ?? 0) + 1); };
  for (const e of live.entities.values()) { const l = layerOfEntity(e); if (!l) continue; let a = by.get(l.id); if (!a) by.set(l.id, (a = [])); a.push(e); note(l, e.source); }
  for (const e of live.events.values()) { if (e.end && e.end < Date.now()) continue; const l = layerOfEvent(e); if (!l) continue; evN.set(l.id, (evN.get(l.id) ?? 0) + 1); note(l, e.source); }
  const vehicles = transit.vehicles, counts: Record<string, number> = {};
  for (const v of vehicles) { const m = String(v.props.mode); counts[m] = (counts[m] ?? 0) + 1; }
  let bikes = 0, scooters = 0;
  for (const e of by.get('bikes') ?? []) { const p = e.props as any, n = Number(p.bikes ?? p.count ?? 0) || 0; if (e.source === 'scooters') scooters += n; else bikes += n; }
  const weather: any = live.get('weather'), radar: any = live.get('radar');

  const out: LayerInfo[] = [];
  for (const l of LAYERS) {
    const ents = by.get(l.id) ?? [], n = ents.length + (evN.get(l.id) ?? 0);
    if (n) seen.add(l.id);
    if (!(l.id in SOURCES) && !seen.has(l.id)) continue;
    const srcs = [...new Set([...(SOURCES[l.id] ?? []), ...[...(src.get(l.id)?.keys() ?? [])]])];
    const f = SIMULATED.has(l.id) ? { status: 'simulated' as Status, updated: null, error: null } : freshness(srcs, live.health);
    let summary = '', legend: LegendItem[] = [];
    const modes = MODES_OF[l.id];
    if (modes) {
      const vs = vehicles.filter((v) => modes.includes(v.props.mode as Mode)), p = punctuality(vs);
      const noun = modes.length === 1 ? NOUN[modes[0]] : LAYER_NOUN[l.id] ?? ['vehicle', 'vehicles'];
      summary = vs.length ? `${plural(vs.length, noun[0], noun[1])} · ${p.pct == null ? 'no live delays' : `${p.pct}% on time`}` : transit.status !== 'ready' ? `timetable ${transit.status}…` : `no ${noun[1]} running`;
      legend = modes.filter((m) => counts[m]).map((m) => ({ color: MODE_SWATCH[m], label: MODE_NAME[m], count: counts[m] }));
      if (p.live) legend.push({ color: '#40d678', label: 'On time or under 2 min late', count: p.live - p.warn - p.bad }, { color: '#ffb300', label: '2–5 min late', count: p.warn }, { color: '#ff5b4f', label: 'Over 5 min late', count: p.bad });
      const liveFix = vs.filter((v) => v.basis === 'observed').length;
      if (vs.length) legend.push({ color: '#9ccfa6', label: 'Placed by a live GPS fix', count: liveFix }, { color: '#8fc0d6', label: 'Timetable + live delay', count: vs.filter((v) => v.basis === 'estimated').length }, { color: '#e0b878', label: 'Timetable only', count: vs.filter((v) => v.basis === 'scheduled').length });
    } else if (l.id === 'air') {
      const ground = ents.filter((e) => (e.props as any).onGround).length, up = ents.length - ground;
      summary = ents.length ? `${fmtN(up)} airborne · ${fmtN(ground)} on ground` : 'no aircraft reported';
      legend = [{ color: l.color, label: 'Airborne', count: up }, { color: '#8d8a86', label: 'On the ground', count: ground }];
    } else if (l.id === 'bikes') {
      const st = ents.filter((e) => e.source !== 'scooters' && !e.id.includes(':free:')), empty = st.filter((e) => !(e.props as any).bikes).length;
      summary = ents.length ? `${fmtN(bikes)} bikes · ${fmtN(st.length)} stations${scooters ? ` · ${fmtN(scooters)} e-scooters` : ''}` : 'no bikes reported';
      const ops = new Map<string, number>(); for (const e of ents) { const k = e.source === 'scooters' ? 'Dott e-scooters' : e.source === 'callabike' ? 'Call a Bike' : 'nextbike'; ops.set(k, (ops.get(k) ?? 0) + (Number((e.props as any).bikes ?? (e.props as any).count ?? 0) || 0)); }
      legend = [{ color: l.color, label: 'Ring: share of docks with a bike' }, { color: '#9aa0a6', label: 'Empty stations', count: empty }, ...[...ops].map(([label, count]) => ({ color: label === 'Dott e-scooters' ? '#e0a526' : label === 'Call a Bike' ? '#d9534f' : '#2f7fc1', label, count }))];
    } else if (l.id === 'speed') {
      const lv = [0, 0, 0, 0]; for (const e of ents) { const r = Number((e.props as any).ratio); lv[r > 0.85 ? 0 : r > 0.6 ? 1 : r > 0.35 ? 2 : 3]++; }
      summary = ents.length ? `${fmtN(ents.length)} road sections · ${fmtN(lv[3])} jammed` : 'no live road speeds';
      legend = [{ color: '#5f9a5d', label: 'Free flow', count: lv[0] }, { color: '#d9b02b', label: 'Slow', count: lv[1] }, { color: '#d9772b', label: 'Heavy', count: lv[2] }, { color: '#b8322b', label: 'Jammed', count: lv[3] }];
    } else if (l.id === 'clouds') {
      summary = weather?.cloud != null ? `Cloud cover ${Math.round(weather.cloud * 100)}%${weather.text ? ` · ${String(weather.text).toLowerCase()}` : ''}` : 'waiting for the forecast';
      legend = (['cloudLow', 'cloudMid', 'cloudHigh'] as const).filter((k) => weather?.[k] != null).map((k) => ({ color: k === 'cloudLow' ? '#c9d1d8' : k === 'cloudMid' ? '#9aa7b3' : '#6f7d8a', label: `${k.slice(5)} clouds ${Math.round(weather[k] * 100)}%` }));
    } else if (l.id === 'radar') {
      summary = radar?.url ? (radar.maxMmH > 0.1 ? `Rain over Berlin · up to ${radar.maxMmH.toFixed(1)} mm/h` : 'No rain on the radar') : radar?.note ? 'No recent radar picture' : 'waiting for the radar';
      legend = [{ color: '#9fd0ff', label: 'Light rain' }, { color: '#3d7fd9', label: 'Moderate' }, { color: '#7a3ed6', label: 'Heavy' }];
      if (radar?.frames?.length) legend.push({ color: '#8fc0d6', label: 'Frames in the loop', count: radar.frames.length });
    } else if (l.id === 'zones') {
      summary = 'Dott no-parking and slow zones · close up';
      legend = [{ color: l.color, label: 'No parking' }];
    } else if (l.id === 'traffic') {
      summary = 'Simulated cars · busier at rush hour';
      legend = [{ color: l.color, label: 'Not live data: street cars follow a typical day' }];
    } else if (l.id === 'markets' || l.id === 'food') {
      const open = ents.filter((e) => (e.props as any)[l.id === 'markets' ? 'market' : 'food']?.open).length, noun = LAYER_NOUN[l.id];
      summary = n ? `${plural(n, noun[0], noun[1])} · ${fmtN(open)} open now` : `no ${noun[1]} yet`;
      legend = [{ color: l.color, label: 'Open now', count: open }, { color: '#8d8a86', label: 'Closed', count: n - open }];
    } else if (l.id === 'buoys') {
      const w = new Map<string, number>(); for (const e of ents) { const k = String(e.label).split(' at ')[0]; w.set(k, (w.get(k) ?? 0) + 1); }
      summary = n ? `${plural(n, 'gauge', 'gauges')} · ${[...w.keys()].slice(0, 3).join(', ')}` : 'no gauges reporting';
      legend = [...w].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, count]) => ({ color: l.color, label, count }));
    } else {
      const noun = LAYER_NOUN[l.id] ?? ['item', 'items'];
      summary = n ? plural(n, noun[0], noun[1]) : l.id === 'weatheralerts' ? 'No weather warnings' : `no ${noun[1]} right now`;
      legend = [...(src.get(l.id) ?? new Map())].map(([s, c]) => ({ color: l.color, label: SRC_NAME[s] ?? s, count: c }));
    }
    out.push({ layer: l, group: groupOf(l), n, summary, legend, ...f, sources: srcs });
  }
  return { layers: out, modes: { counts, bikes, scooters } };
}
const SRC_NAME: Record<string, string> = { roadworks: 'VIZ Berlin', warnings: 'DWD warnings', space: 'CelesTrak', air: 'Air quality (BLUME / UBA)', landmarks: 'Wikidata', museums: 'Wikidata', wall: 'Berlin Wall', wallpieces: 'Surviving pieces', divided: 'Divided Berlin', traffic: 'VIZ traffic', transit: 'VBB / BVG' };
