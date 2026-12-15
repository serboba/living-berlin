// A station's live departure board ("Where is my bus?"). Rows are keyed by departure and patched in place every few
// seconds, so a tap that lands during an update still reaches its row. Every row is a button: a vehicle already on its
// way is selected, the camera frames it together with the stop, and its card opens with its next stops and the time it
// reaches this stop. A trip that has not set off yet says when and where it starts.
// Used by the search drawer and by the card of a station picked on the map. Ported from web/src/ui/search.ts.
import { h } from '../../ui/dom.ts';
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { cleanStop, type Departure, type DeparturesResult } from '../../../../../shared/transit-search.ts';
import { isReplacement, type Mode } from '../../../../../shared/transit.ts';
import { MODE_NAME, delayInfo, hhmm, icon, lineBadge, setText } from './util.ts';

const DATA_MS = 15e3, TICK_MS = 5e3;
const inMin = (t: number, now: number) => { const m = Math.floor((t - now) / 60); return m <= 0 ? 'now' : `${m} min`; };
const sig = (x: Departure) => [x.line.key, x.line.name, x.line.color, x.headsign, x.t, x.p, x.delay, x.canceled, x.running].join('\u0001');

export interface BoardOptions {
  /** a departure row was tapped (the station's id and name come along for the vehicle card's "at this stop" row) */
  pick: (x: Departure, station: { id: number; name: string; lon: number; lat: number }) => void;
  /** optional: rows shown at most (the card of a station shows fewer than the search drawer) */
  limit?: number;
}

export function createBoard(stationId: number, opts: BoardOptions) {
  let data: DeparturesResult | null = null, at = 0, mode: Mode | 'all' = 'all', chipKey = '', timer = 0, gone = 0, busy = false;
  const chips = h('div', { class: 'lbh-st-chips', role: 'group', 'aria-label': 'Filter by mode' });
  const list = h('ol', { class: 'lbh-deps', 'aria-label': 'Departures' });
  const empty = h('p', { class: 'lbh-empty', hidden: true }, 'No departures in the next hour.');
  const loading = h('p', { class: 'lbh-empty' }, 'Loading departures…');
  const foot = h('p', { class: 'lbh-dep-foot' });
  // data-keep: one live element shared by every redraw of the card (ui/app.ts refreshPanel must always put it back)
  const el = h('div', { class: 'lbh-board', 'data-keep': '' }, chips, loading, list, empty, foot);
  const rows = new Map<string, { li: HTMLElement; sig: string }>();

  function row(x: Departure, now: number): HTMLElement {
    const di = delayInfo(x.delay, x.canceled), eff = x.p ?? x.t;
    const b = h('button', { class: 'lbh-dep' + (x.running ? ' is-running' : ''), type: 'button', title: x.running ? 'Show where it is now' : 'Not on its way yet: when it starts' },
      lineBadge(x.line.name, x.line.mode, x.line.color, 'md'),
      h('span', { class: 'lbh-dep-main' },
        h('span', { class: 'lbh-dep-to' }, cleanStop(x.headsign), isReplacement(x.line.mode, x.line.name) ? h('span', { class: 'lbh-dep-kind' }, ' · Replacement bus') : null),
        h('span', { class: 'lbh-dep-meta' }, h('span', {}, hhmm(x.t * 1000)), h('span', { class: `lbh-chip ${di.cls}` }, di.text),
          x.running ? h('span', { class: 'lbh-dep-where' }, icon('locate', 'lb-ic'), 'where is it?') : h('span', { class: 'lbh-dep-wait' }, 'not on its way yet'))),
      h('span', { class: 'lbh-dep-in' + (x.canceled ? ' is-x' : '') }, inMin(eff, now)));
    b.addEventListener('click', () => { const s = data?.station; if (s) opts.pick(x, { id: s.id, name: s.name, lon: s.lon, lat: s.lat }); });
    return h('li', {}, b);
  }

  function render() {
    if (!data) return; loading.hidden = true;
    const d = data, now = Date.now() / 1000, modes = [...new Set(d.departures.map((x) => x.line.mode))];
    const cm = modes.length > 1 ? (['all', ...d.station.modes.filter((m) => modes.includes(m))] as (Mode | 'all')[]) : [];
    if (cm.join('|') !== chipKey) {
      chipKey = cm.join('|'); if (!cm.includes(mode)) mode = 'all';
      chips.replaceChildren(...cm.map((m) => h('button', { class: 'lbh-fchip', type: 'button', 'data-mode': m, 'aria-pressed': 'false', onclick: () => { mode = m; render(); } }, m === 'all' ? 'All' : MODE_NAME[m])));
    }
    chips.hidden = !cm.length; chips.querySelectorAll<HTMLElement>('button').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.mode === mode)));
    const deps = d.departures.filter((x) => mode === 'all' || x.line.mode === mode).slice(0, opts.limit ?? 40), seen = new Set<string>();
    let prev: Element | null = null;
    for (const x of deps) {
      let id = `${x.key}|${x.t}`; while (seen.has(id)) id += '+'; seen.add(id);
      const s = sig(x); let r = rows.get(id);
      if (!r) { r = { li: row(x, now), sig: s }; rows.set(id, r); }
      else if (r.sig !== s) { r.li.replaceChildren(...row(x, now).childNodes); r.sig = s; }
      else setText(r.li.querySelector('.lbh-dep-in'), inMin(x.p ?? x.t, now));
      const want: Element | null = prev ? prev.nextElementSibling : list.firstElementChild;
      if (want !== r.li) list.insertBefore(r.li, want);
      prev = r.li;
    }
    for (const [id, r] of rows) if (!seen.has(id)) { r.li.remove(); rows.delete(id); }
    list.hidden = !deps.length; empty.hidden = deps.length > 0;
    const live = d.departures.some((x) => x.p !== null);
    setText(foot, `${live ? 'Live delays from VBB where available; “timetable” rows have no live data yet.' : 'No live data for these yet: timetable times.'} Tap a departure to see where it is now. Updated ${hhmm(at)}.`);
  }

  async function fetchData() {
    if (busy) return; busy = true;
    try { const d = await transitApi.departures(stationId, 40, 3600); if (d) { data = d; at = Date.now(); render(); } else if (!data) setText(loading, 'The timetable is still loading…'); }
    catch { if (!data) setText(loading, 'Departures could not be loaded.'); } finally { busy = false; }
  }
  /** Keep running while on screen (a card being redrawn takes the board out and puts it back in the same moment). */
  function start() {
    if (timer) return; gone = 0; let last = Date.now();
    void fetchData();
    timer = window.setInterval(() => {
      if (!el.isConnected) { if (++gone > 3) stop(); return; } gone = 0;
      if (document.hidden) return;
      if (Date.now() - last > DATA_MS) { last = Date.now(); void fetchData(); } else render();
    }, TICK_MS);
  }
  function stop() { clearInterval(timer); timer = 0; }
  start();
  return { el, start, stop, station: () => data?.station ?? null };
}
