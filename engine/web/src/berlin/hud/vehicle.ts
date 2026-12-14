// The card of a bus, tram or train at the classic app's level of detail (web/src/layers/transit.ts makeSelection):
// line badge in its colour, direction, delay, punctuality, the previous and next stops with their times, and how the
// drawn position is known. The engine's App draws the card (title, rows, its Follow buttons and provenance line); this
// gives it the title and rows for transit vehicles (App.hud.vehicle).
import { h } from '../../ui/dom.ts';
import type { Entity } from '../../../../shared/model.ts';
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { cleanStop, stationName } from '../../../../../shared/transit-search.ts';
import { kindLabel, type Mode, type TripDetail } from '../../../../../shared/transit.ts';
import { transit } from '../transit/feed.ts';
import { punctuality } from './stats.ts';
import { chip, delayInfo, hhmm, lineBadge, row } from './util.ts';

const REFRESH_MS = 15e3;
const cache = new Map<string, { at: number; d: TripDetail | null; busy: boolean }>();
function detail(key: string): TripDetail | null {
  let c = cache.get(key); const now = Date.now();
  if (!c) { c = { at: 0, d: null, busy: false }; cache.set(key, c); if (cache.size > 40) cache.delete(cache.keys().next().value!); }
  if (!c.busy && now - c.at > REFRESH_MS) {
    c.busy = true; const cc = c;
    transitApi.trip(key).then((d) => { cc.d = d ?? cc.d; }).catch(() => {}).finally(() => { cc.busy = false; cc.at = Date.now(); });
  }
  return c.d;
}

/** The stop a visitor came from (a tapped departure row): the card then says when the vehicle gets there. */
export interface Watch { key: string; station: string; t: number; p: number | null }
let watch: Watch | null = null;
export const setWatch = (w: Watch | null) => { watch = w; };

const BASIS: Record<string, [string, string]> = {
  observed: ['Observed', 'live GPS fix from BVG, carried forward along the timetable'],
  estimated: ['Estimated', 'timetable + live delay (VBB GTFS-RT)'],
  scheduled: ['Scheduled', 'timetable only, no live data for this trip'],
};

/** Title and rows for the engine's card, or null for anything that is not a VBB vehicle. */
export function vehicleCard(e: Entity, underground: boolean): { kick: string; title: Node; rows: (Node | null)[] } | null {
  if (e.source !== 'transit' || !e.props.trip) return null;
  const p = e.props as any, mode = p.mode as Mode, key = String(p.trip), d = detail(key), now = Date.now() / 1000;
  const delay: number | null = typeof p.delay === 'number' ? p.delay : d?.delay ?? null, di = delayInfo(delay);
  const to = d ? cleanStop(d.headsign) : p.to;
  const title = h('span', { class: 'lbh-ctitle' }, lineBadge(String(p.line), mode, String(p.color ?? '#888'), 'lg'), h('span', {}, to ? `→ ${to}` : kindLabel(mode, String(p.line))));
  const rows: (Node | null)[] = [];
  rows.push(row('Line', lineBadge(String(p.line), mode, String(p.color ?? '#888'), 'sm'), ` ${kindLabel(mode, String(p.line))}`));
  if (to) rows.push(row('Direction', to));
  rows.push(row('Delay', chip(di.text, di.cls), delay != null && Math.abs(delay) >= 60 ? '' : null));
  // the line's punctuality right now, over its vehicles with live delays
  const same = transit.vehicles.filter((v) => v.props.line === p.line && v.props.mode === mode), pu = punctuality(same);
  rows.push(row('Punctuality', pu.pct == null ? `${same.length} on the line now, no live delays` : pu.live < 3 ? `${pu.live === 1 ? 'the only' : 'one of two'} ${p.line} with live delays now` : `${pu.pct}% of ${p.line} on time now (${pu.live} with live data)`));
  const w = watch && watch.key === key ? watch : null;
  if (d && d.stops.length) {
    let next = d.next; while (next < d.stops.length - 1 && (d.stops[next].p ?? d.stops[next].t) < now - 20) next++;
    const when = (k: number) => { const s = d.stops[k], t = s.p ?? s.t, mins = Math.round((t - now) / 60), dd = s.p != null ? Math.round((s.p - s.t) / 60) : 0; return { t, mins, dd }; };
    const wantName = w ? stationName(w.station) : null;
    const wi = wantName ? d.stops.findIndex((s, k) => k >= next && stationName(s.name) === wantName) : -1;
    if (w) {
      const x = wi >= 0 ? when(wi) : null, t = x ? x.t : w.p ?? w.t, mins = Math.round((t - now) / 60);
      rows.unshift(h('p', { class: 'lbh-eta' }, h('span', {}, `At ${stationName(w.station)}`), h('b', {}, mins <= 0 ? (wi < 0 && t < now - 60 ? 'passed' : 'now') : `in ${mins} min`), h('em', {}, ` ${hhmm(t * 1000)}${x && x.dd > 0 ? ` (+${x.dd})` : ''}${wi > next ? ` · ${wi - next} stop${wi - next === 1 ? '' : 's'} away` : wi === next ? ' · next stop' : ''}`)));
    }
    if (next > 0) { const s = d.stops[next - 1]; rows.push(row('Previous stop', h('span', { class: 'lbh-stop' }, h('b', {}, cleanStop(s.name)), h('span', { class: 'lbh-stop-t' }, ` ${hhmm((s.p ?? s.t) * 1000)}`)))); }
    // upcoming stops with times: the next eight, the visitor's stop and the terminus
    const show = new Set<number>(); for (let k = next; k < Math.min(d.stops.length, next + 8); k++) show.add(k); if (wi >= 0) show.add(wi); show.add(d.stops.length - 1);
    let gap = -1;
    const items = [...show].sort((a, b) => a - b).flatMap((k) => {
      const s = d.stops[k], x = when(k), out: Node[] = [];
      if (gap >= 0 && k > gap + 1) out.push(h('li', { class: 'lbh-up-gap' }, `${k - gap - 1} more stop${k - gap - 1 === 1 ? '' : 's'}`));
      gap = k;
      out.push(h('li', { class: (k === wi ? 'is-watch ' : '') + (k === next ? 'is-next' : '') }, h('i'), h('span', { class: 'lbh-up-n' }, cleanStop(s.name)), h('span', { class: 'lbh-up-t' }, hhmm(x.t * 1000), x.dd > 0 ? h('em', { class: x.dd >= 5 ? 'is-bad' : x.dd >= 2 ? 'is-warn' : '' }, ` +${x.dd}`) : null), h('span', { class: 'lbh-up-in' }, x.mins <= 0 ? 'now' : `${x.mins} min`)));
      return out;
    });
    rows.push(h('div', { class: 'lbh-up' }, h('h3', {}, p.status === 'STOPPED_AT' && next === d.next ? 'At the stop now, then' : 'Next stops'), h('ol', {}, ...items)));
    rows.push(row('From', cleanStop(d.origin)));
  } else {
    if (w) rows.unshift(h('p', { class: 'lbh-eta' }, h('span', {}, `At ${stationName(w.station)}`), h('b', {}, `${Math.max(0, Math.round(((w.p ?? w.t) - now) / 60))} min`), h('em', {}, ` ${hhmm((w.p ?? w.t) * 1000)}`)));
    rows.push(row('Next stop', p.stop ? String(p.stop) : 'loading…'));
  }
  const b = BASIS[e.basis] ?? [e.basis, ''];
  rows.push(row('Position', chip(b[0], 'is-' + e.basis), ` ${b[1]}`));
  if (underground) rows.push(row('Now', 'Underground'));
  if (p.cars > 1) rows.push(row('Cars drawn', String(p.cars)));
  return { kick: `${p.modeName ?? kindLabel(mode, String(p.line))} · ${di.text}`, title, rows };
}

/** The card of a station picked on the map: its lines and the live board whose rows find each vehicle. */
export function stationCard(e: Entity, board: (id: number) => HTMLElement | null): { kick: string; title: Node; rows: (Node | null)[] } | null {
  const sid = /^vbb:(\d+)$/.exec(String(e.props.stopId ?? ''))?.[1]; if (e.kind !== 'station' || e.source !== 'transit' || !sid) return null;
  const p = e.props as any, names: string[] = p.names ?? [], colors: string[] = p.colors ?? [];
  const lines = h('div', { class: 'lbh-sr-badges lbh-st-lines' }, ...names.map((n, i) => lineBadge(n, /^U/.test(n) ? 'ubahn' : /^S/.test(n) ? 'sbahn' : /^(RE|RB|FEX)/.test(n) ? 'rail' : /^F\d/.test(n) ? 'ferry' : 'tram', colors[i] ?? '#777', 'sm')));
  const b = board(+sid);
  return { kick: String(p.kick ?? 'Station'), title: document.createTextNode(e.label), rows: [lines, b ? h('h3', {}, 'Departures · tap one to see where it is') : null, b] };
}
