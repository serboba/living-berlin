// Transit search: stations and lines as you type, a live departures board per station and a line view (stops in
// order, the vehicles on it now). A bottom sheet on phones, a panel on the left on desktop. Opened from the rail's
// Search button, "/" on desktop, or a tap on a station marker (the 'lb:open-station' event, see layers/feeds/stations.ts).
// All the work happens in the transit worker (shared/transit-search.ts); this file only renders.
import './search.css';
import { PathLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import { h, setText, hhmm } from './dom.ts';
import { icon } from './icons.ts';
import { transitApi } from '../transit/client.ts';
import { focus, focusView, type FocusId } from '../core/focus.ts';
import type { LayerController, Selection } from '../core/types.ts';
import { MODE_LABEL, isReplacement, kindLabel, type Mode } from '../../../shared/transit.ts';
import type { Departure, DeparturesResult, LineRef, LineResult, SearchResults, StationHit } from '../../../shared/transit-search.ts';

// ---------- line badges (BVG style) ----------

const hexRGB = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
/** Relative luminance (WCAG) of a hex colour. */
function luminance(c: string): number {
  const [r, g, b] = hexRGB(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** A line's badge: U lines as rounded rectangles, S lines as pills, trams/buses/regional as rectangles in their colours.
 *  A rail replacement bus (VBB publishes them as bus routes named "U6", "S41") reads "SEV U6" in bus colour. */
export function lineBadge(l: Pick<LineRef, 'name' | 'mode' | 'color'>, size: 'sm' | 'md' | 'lg' = 'md'): HTMLElement {
  const repl = isReplacement(l.mode, l.name);
  const el = h('span', {
    class: `lb-lb lb-lb--${size}${repl ? ' is-repl' : ''}${/^M\d/.test(l.name) ? ' is-metro' : ''}`,
    'data-mode': l.mode, title: `${kindLabel(l.mode, l.name)} ${l.name}`, text: repl ? `SEV ${l.name}` : l.name,
  });
  el.style.setProperty('--c', l.color);
  el.style.setProperty('--t', luminance(l.color) > 0.42 ? '#14161c' : '#ffffff');
  return el;
}
const MODE_SHORT: Record<Mode, string> = { ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram', bus: 'Bus', rail: 'Regional', ferry: 'Ferry' };
const MODE_NOUN: Record<Mode, [string, string]> = {
  ubahn: ['train', 'trains'], sbahn: ['train', 'trains'], rail: ['train', 'trains'], tram: ['tram', 'trams'], bus: ['bus', 'buses'], ferry: ['ferry', 'ferries'],
};
/** Focus view that shows a mode, to leave a focus view that would hide the picked thing. */
const FOCUS_OF: Partial<Record<Mode, FocusId>> = { ubahn: 'ubahn', sbahn: 'sbahn', rail: 'sbahn', tram: 'tram', bus: 'bus' };

function delayInfo(d: number | null, canceled = false): { text: string; cls: string } {
  if (canceled) return { text: 'cancelled', cls: 'is-bad' };
  if (d === null) return { text: 'timetable', cls: 'is-plan' };
  if (Math.abs(d) < 60) return { text: 'on time', cls: 'is-ok' };
  const m = Math.round(Math.abs(d) / 60);
  return d > 0 ? { text: `+${m} min`, cls: m >= 5 ? 'is-bad' : m >= 2 ? 'is-warn' : 'is-ok' } : { text: `${m} min early`, cls: 'is-early' };
}
const inMin = (t: number, now: number) => { const m = Math.floor((t - now) / 60); return m <= 0 ? 'now' : `${m} min`; };

// ---------- the panel ----------

type View =
  | { kind: 'results' }
  | { kind: 'station'; id: number; hit: StationHit | null; data: DeparturesResult | null; mode: Mode | 'all'; at: number }
  | { kind: 'line'; ref: LineRef; data: LineResult | null; dir: number; at: number; fitted: boolean };

export interface SearchOptions {
  map: maplibregl.Map;
  controllers: LayerController[];
  /** Show a vehicle card (the HUD's showSelection, as wrapped by main.ts). */
  showSelection: (sel: Selection | null) => void;
  onOpenChange: () => void;
  /** Close other panels (layers sheet, menus) when the search opens. */
  closeOthers: () => void;
}

const isPhone = () => window.matchMedia('(max-width: 699px)').matches;

export function createSearch(opts: SearchOptions) {
  const { map } = opts;
  const transit = () => opts.controllers.find((c) => c.id === 'transit');

  // header
  const input = h('input', {
    class: 'lb-search-input', type: 'search', placeholder: 'Station or line, e.g. U6', autocomplete: 'off',
    autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', 'aria-label': 'Search stations and lines',
    'aria-controls': 'lb-search-body',
  }) as HTMLInputElement;
  const clearBtn = h('button', { class: 'lb-search-clear', type: 'button', 'aria-label': 'Clear', hidden: true }, icon('close'));
  const field = h('label', { class: 'lb-search-field' }, icon('search', 'lb-ic lb-search-mag'), input, clearBtn);
  const backBtn = h('button', { class: 'lb-iconbtn lb-search-back', type: 'button', 'aria-label': 'Back to results', title: 'Back' }, icon('back'));
  const titleBox = h('div', { class: 'lb-search-title' });
  const closeBtn = h('button', { class: 'lb-iconbtn lb-search-close', type: 'button', 'aria-label': 'Close search (Esc)', title: 'Close (Esc)' }, icon('close'));
  const grab = h('button', { class: 'lb-search-grab', type: 'button', 'aria-label': 'Resize panel' });
  const bar = h('header', { class: 'lb-search-bar' }, backBtn, field, titleBox, closeBtn);
  const body = h('div', { class: 'lb-search-body', id: 'lb-search-body', 'aria-live': 'polite' });
  const note = h('p', { class: 'lb-search-note', role: 'status', hidden: true });
  const el = h('section', { class: 'lb-search lb-glass', role: 'dialog', 'aria-label': 'Search public transport', hidden: true }, grab, bar, body, note);

  let open = false;
  let stack: View[] = [{ kind: 'results' }];
  let results: SearchResults | null = null;
  let seq = 0;
  let debounce = 0;
  let timer = 0;
  let noteTimer = 0;
  /** The live departures board currently in the body (renderStation updates it in place). */
  let board: {
    view: View; chipKey: string; chips: HTMLElement | null; list: HTMLOListElement; empty: HTMLElement; foot: HTMLElement;
    rows: Map<string, { li: HTMLElement; sig: string }>;
  } | null = null;
  /** A search is in flight for the text in the box; the shown results are for an older query. */
  let pending = false;
  let enterWhenDone = false;
  const top = () => stack[stack.length - 1];

  // ---------- map overlays ----------
  const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;
  let highlighted: string | null = null;
  function syncHighlight() {
    const lv = open || hiddenForCard ? [...stack].reverse().find((v): v is Extract<View, { kind: 'line' }> => v.kind === 'line') : undefined;
    const key = lv?.ref.key ?? null;
    if (key !== highlighted) { highlighted = key; transit()?.highlightLine?.(key); }
  }
  function deckLayers(nowMs: number): Layer[] {
    if (!open && !hiddenForCard) return [];
    const out: Layer[] = [];
    const v = top();
    const lv = [...stack].reverse().find((x): x is Extract<View, { kind: 'line' }> => x.kind === 'line');
    if (lv?.data && highlighted) {
      const rgb = hexRGB(lv.data.line.color);
      const paths = lv.data.paths;
      out.push(new PathLayer<number[]>({
        id: 'search-line-glow', data: paths, getPath: (d) => d as any, positionFormat: 'XY',
        getColor: [...rgb, 70], getWidth: 16, widthUnits: 'pixels', capRounded: true, jointRounded: true, parameters: ON_TOP,
      }), new PathLayer<number[]>({
        id: 'search-line-core', data: paths, getPath: (d) => d as any, positionFormat: 'XY',
        getColor: [...rgb, 235], getWidth: 4, widthUnits: 'pixels', capRounded: true, jointRounded: true, parameters: ON_TOP,
      }), new ScatterplotLayer({
        id: 'search-line-stops', data: lv.data.directions[lv.dir]?.stops ?? [],
        getPosition: (d: { lon: number; lat: number }) => [d.lon, d.lat], getRadius: 4.5, radiusUnits: 'pixels',
        getFillColor: [255, 255, 255, 240], getLineColor: [...rgb, 255], stroked: true, getLineWidth: 2.5, lineWidthUnits: 'pixels',
        parameters: ON_TOP,
      }));
    }
    if (v.kind === 'station' && v.hit) {
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 380);
      out.push(new ScatterplotLayer({
        id: 'search-station', data: [v.hit], getPosition: (d: StationHit) => [d.lon, d.lat],
        getRadius: 14 + 6 * pulse, radiusUnits: 'pixels', filled: true, stroked: true,
        getFillColor: [244, 193, 63, Math.round(40 + 30 * (1 - pulse))], getLineColor: [244, 193, 63, 230], getLineWidth: 2.5, lineWidthUnits: 'pixels',
        updateTriggers: { getRadius: pulse, getFillColor: pulse }, parameters: ON_TOP,
      }));
    }
    return out;
  }

  // ---------- camera ----------
  /** Screen area the panel leaves free for the map: [left, top, right, bottom] in px. */
  function freeArea(): [number, number, number, number] {
    const W = window.innerWidth, H = window.innerHeight;
    const r = el.getBoundingClientRect();
    const rail = document.querySelector('.lb-rail')?.getBoundingClientRect();
    const right = rail ? rail.left - 8 : W;
    if (el.hidden) return [0, 0, right, H];
    if (r.width > W * 0.8) { // phone sheet
      const brand = document.querySelector('.lb-brand')?.getBoundingClientRect();
      return [0, (brand?.bottom ?? 0) + 6, right, r.top];
    }
    return [r.right + 8, 0, right, H];
  }
  function flyToStation(hit: StationHit) {
    const [l, t, r, b] = freeArea();
    const W = window.innerWidth, H = window.innerHeight;
    map.flyTo({ center: [hit.lon, hit.lat], zoom: Math.max(map.getZoom(), 15.6), offset: [(l + r) / 2 - W / 2, (t + b) / 2 - H / 2], duration: 1400, essential: true });
  }
  function fitLine(d: LineResult) {
    const [l, t, r, b] = freeArea();
    const W = window.innerWidth, H = window.innerHeight;
    const pad = { left: l + 24, top: t + 24, right: W - r + 24, bottom: H - b + 24 };
    if (pad.left + pad.right > W - 80 || pad.top + pad.bottom > H - 80) return;
    map.fitBounds([[d.bbox[0], d.bbox[1]], [d.bbox[2], d.bbox[3]]], { padding: pad, duration: 1400, maxZoom: 15, pitch: Math.min(map.getPitch(), 25), essential: true });
  }

  // ---------- vehicles ----------
  let hiddenForCard = false;
  function selectVehicle(key: string, mode: Mode) {
    const tc = transit();
    if (!tc?.selectionFor) return;
    const f = focus.get();
    if (f !== 'all' && !focusView(f).modes?.includes(mode)) focus.set('all');
    const sel = tc.selectionFor(key);
    if (!sel) { flash('That vehicle isn’t on the map right now.'); return; }
    if (isPhone()) { hiddenForCard = true; setOpen(false, true); }
    opts.showSelection(sel);
    const pos = sel.position();
    if (!pos) return;
    const [l, t, r, b] = freeArea();
    const W = window.innerWidth, H = window.innerHeight;
    // phone: the vehicle card (~38% of the screen) covers the bottom
    const offY = isPhone() ? -0.19 * H : (t + b) / 2 - H / 2;
    map.easeTo({ center: pos, zoom: Math.max(map.getZoom(), 15), offset: [isPhone() ? 0 : (l + r) / 2 - W / 2, offY], duration: 900, essential: true });
  }
  function flash(text: string) {
    setText(note, text);
    note.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => { note.hidden = true; }, 3200);
  }

  // ---------- rendering ----------
  const section = (title: string, ...children: (Node | null)[]) => h('section', { class: 'lb-sr-sec' }, h('h3', { class: 'lb-sr-head', text: title }), ...children);

  function stationRow(s: StationHit, onClick: () => void) {
    const MAX = 9;
    const badges = h('span', { class: 'lb-sr-badges' }, ...s.lines.slice(0, MAX).map((l) => lineBadge(l, 'sm')),
      s.lines.length > MAX ? h('span', { class: 'lb-sr-more', text: `+${s.lines.length - MAX}` }) : null);
    return h('button', { class: 'lb-sr-row lb-sr-station', type: 'button', onclick: onClick },
      h('span', { class: 'lb-sr-main' }, h('span', { class: 'lb-sr-name', text: s.name }), badges),
      s.dist != null ? h('span', { class: 'lb-sr-dist', text: s.dist < 1000 ? `${Math.round(s.dist / 10) * 10} m` : `${(s.dist / 1000).toFixed(1)} km` }) : icon('chevron', 'lb-ic lb-sr-chev'));
  }

  function renderResults() {
    const r = results;
    const q = input.value.trim();
    const kids: Node[] = [];
    if (!r) {
      kids.push(h('p', { class: 'lb-sr-empty', text: 'Loading the timetable…' }));
    } else {
      const lines = r.lines.length ? section('Lines', h('div', { class: 'lb-sr-list' }, ...r.lines.map((l) =>
        h('button', { class: 'lb-sr-row lb-sr-line', type: 'button', onclick: () => openLine(l) },
          lineBadge(l, 'lg'),
          h('span', { class: 'lb-sr-main' }, h('span', { class: 'lb-sr-name', text: l.ends || MODE_LABEL[l.mode] }),
            h('span', { class: 'lb-sr-sub', text: kindLabel(l.mode, l.name) })),
          icon('chevron', 'lb-ic lb-sr-chev'))))) : null;
      const stations = r.stations.length ? section(q ? 'Stations' : 'Stations nearby', h('div', { class: 'lb-sr-list' }, ...r.stations.map((s) => stationRow(s, () => openStation(s.id, s))))) : null;
      const lineFirst = /\d/.test(q) && q.length <= 5;
      if (lineFirst) kids.push(...[lines, stations].filter((x): x is HTMLElement => !!x));
      else kids.push(...[stations, lines].filter((x): x is HTMLElement => !!x));
      if (q && !r.lines.length && !r.stations.length) kids.push(h('p', { class: 'lb-sr-empty', text: `Nothing found for “${q}”.` }));
      if (!q) kids.unshift(h('p', { class: 'lb-sr-hint', text: 'Find a station for its live departures, or a line (U6, S41, M10, 100) to see where its vehicles are.' }));
    }
    body.dataset.q = r?.q ?? '';
    board = null;
    body.classList.toggle('is-pending', pending && !!r);
    body.setAttribute('aria-busy', String(pending));
    body.replaceChildren(...kids);
  }

  function renderStation(v: Extract<View, { kind: 'station' }>) {
    const d = v.data;
    const hit = d?.station ?? v.hit;
    titleBox.replaceChildren(
      h('h2', { class: 'lb-st-name', text: hit?.name ?? 'Station' }),
      h('div', { class: 'lb-st-modes' }, ...(hit?.modes ?? []).map((m) => h('span', { class: 'lb-mode-tag', 'data-mode': m, text: MODE_SHORT[m] }))),
    );
    if (!d) { board = null; body.replaceChildren(h('p', { class: 'lb-sr-empty', text: 'Loading departures…' })); return; }
    const now = Date.now() / 1000;
    const modes = [...new Set(d.departures.map((x) => x.line.mode))];
    const chipModes = modes.length > 1 ? (['all', ...hit!.modes.filter((m) => modes.includes(m))] as (Mode | 'all')[]) : [];
    // The board is updated in place every few seconds (rows keyed by departure), so a tap that lands during an
    // update still reaches its row. Only a new station view, or a different set of filter chips, builds it afresh.
    const chipKey = chipModes.join('|');
    if (!board || board.view !== v || board.chipKey !== chipKey || !body.contains(board.list)) {
      const chips = chipModes.length ? h('div', { class: 'lb-st-chips', role: 'group', 'aria-label': 'Filter by mode' },
        ...chipModes.map((m) => h('button', {
          class: 'lb-chip', type: 'button', 'aria-pressed': 'false', 'data-mode': m,
          onclick: () => { v.mode = m; renderStation(v); },
        }, m === 'all' ? 'All' : MODE_SHORT[m]))) : null;
      board = {
        view: v, chipKey, chips,
        list: h('ol', { class: 'lb-dep-list' }) as HTMLOListElement,
        empty: h('p', { class: 'lb-sr-empty', text: 'No departures in the next hour.' }),
        foot: h('p', { class: 'lb-dep-foot' }),
        rows: new Map(),
      };
      body.replaceChildren(...[chips, board.list, board.empty, board.foot].filter((x): x is HTMLElement => !!x));
    }
    const b = board;
    b.chips?.querySelectorAll<HTMLElement>('.lb-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.mode === v.mode)));
    const deps = d.departures.filter((x) => v.mode === 'all' || x.line.mode === v.mode);
    const seen = new Set<string>();
    let prev: Element | null = null;
    for (const x of deps) {
      let id = `${x.key}|${x.t}`;
      while (seen.has(id)) id += '+';
      seen.add(id);
      const sig = depSig(x);
      let row = b.rows.get(id);
      if (!row) {
        row = { li: depRow(x, now), sig };
        b.rows.set(id, row);
      } else if (row.sig !== sig) {
        const fresh = depRow(x, now);
        row.li.replaceChildren(...fresh.childNodes);
        row.sig = sig;
      } else {
        const inEl = row.li.querySelector('.lb-dep-in');
        if (inEl) setText(inEl, inMin(x.p ?? x.t, now));
      }
      const want: Element | null = prev ? prev.nextElementSibling : b.list.firstElementChild;
      if (want !== row.li) b.list.insertBefore(row.li, want);
      prev = row.li;
    }
    for (const [id, row] of b.rows) if (!seen.has(id)) { row.li.remove(); b.rows.delete(id); }
    b.list.hidden = deps.length === 0;
    b.empty.hidden = deps.length > 0;
    const live = d.departures.some((x) => x.p !== null);
    setText(b.foot, `${live ? 'Live delays from VBB where available; rows marked “timetable” have no live data yet.' : 'No live data for these yet: timetable times.'} Updated ${hhmm(v.at)}.`);
  }
  /** What a departure row shows, minus the countdown (which is patched in place). */
  const depSig = (x: Departure) => [x.line.key, x.line.name, x.line.color, x.headsign, x.t, x.p, x.delay, x.canceled, x.running].join('\u0001');

  function depRow(x: Departure, now: number) {
    const di = delayInfo(x.delay, x.canceled);
    const eff = x.p ?? x.t;
    const kids = [
      lineBadge(x.line, 'md'),
      h('span', { class: 'lb-dep-main' },
        h('span', { class: 'lb-dep-to' }, x.headsign,
          isReplacement(x.line.mode, x.line.name) ? h('span', { class: 'lb-dep-kind', text: ' · Replacement bus' }) : null),
        h('span', { class: 'lb-dep-meta' },
          h('span', { class: 'lb-dep-time', text: hhmm(x.t * 1000) }),
          h('span', { class: `lb-dep-delay ${di.cls}`, text: di.text }),
          x.running ? h('span', { class: 'lb-dep-onmap', title: 'On its way: tap to show it on the map' }, icon('locate'), 'on map') : null)),
      h('span', { class: `lb-dep-in${x.canceled ? ' is-x' : ''}`, text: inMin(eff, now) }),
    ];
    return h('li', { class: 'lb-dep' }, x.running
      ? h('button', { class: 'lb-dep-row', type: 'button', onclick: () => selectVehicle(x.key, x.line.mode), title: 'Show this vehicle on the map' }, ...kids)
      : h('div', { class: 'lb-dep-row' }, ...kids));
  }

  function renderLine(v: Extract<View, { kind: 'line' }>) {
    const d = v.data;
    const dir = d?.directions[v.dir];
    const flip = h('button', { class: 'lb-ln-flip', type: 'button', title: 'Other direction', 'aria-label': 'Show the other direction', disabled: !d || d.directions.length < 2,
      onclick: () => { v.dir = 1 - v.dir; render(); } }, icon('swap'));
    titleBox.replaceChildren(h('div', { class: 'lb-ln-title' }, lineBadge(v.ref, 'lg'),
      h('div', { class: 'lb-ln-dirbox' }, h('span', { class: 'lb-ln-mode', text: kindLabel(v.ref.mode, v.ref.name) }),
        h('span', { class: 'lb-ln-dir', text: dir ? `to ${dir.headsign}` : '' }))), flip);
    board = null;
    if (!d || !dir) { body.replaceChildren(h('p', { class: 'lb-sr-empty', text: d ? 'This line has no trips in the timetable.' : 'Loading the line…' })); return; }
    const now = Date.now() / 1000;
    const vs = d.vehicles.filter((x) => x.dir === v.dir);
    const all = d.vehicles.length;
    const late = d.vehicles.filter((x) => (x.delay ?? 0) >= 120).length;
    const noun = MODE_NOUN[v.ref.mode];
    const summary = h('p', { class: 'lb-ln-sum' },
      all ? `${all} ${all === 1 ? noun[0] : noun[1]} running · ${vs.length} this way${late ? ` · ${late} late` : ''}` : `No ${noun[1]} running right now.`);
    const vehChip = (x: LineResult['vehicles'][number]) => {
      const di = delayInfo(x.delay);
      return h('button', { class: `lb-veh ${di.cls}`, type: 'button', onclick: () => selectVehicle(x.key, v.ref.mode), title: `Show this ${noun[0]} on the map` },
        h('i', { class: 'lb-veh-dot' }),
        x.at ? 'at stop' : x.eta - now < 60 ? 'arriving' : `in ${inMin(x.eta, now)}`, h('span', { class: 'lb-veh-delay', text: di.text }));
    };
    const items: Node[] = [];
    dir.stops.forEach((s, k) => {
      const coming = vs.filter((x) => x.idx === k && !x.at);
      if (coming.length && k > 0) items.push(h('li', { class: 'lb-ln-gap' }, ...coming.map(vehChip)));
      const here = vs.filter((x) => x.idx === k && (x.at || k === 0));
      items.push(h('li', { class: `lb-ln-stop${k === 0 ? ' is-first' : ''}${k === dir.stops.length - 1 ? ' is-last' : ''}${here.length ? ' has-veh' : ''}` },
        h('i', { class: 'lb-ln-dot' }),
        h('button', { class: 'lb-ln-name', type: 'button', onclick: () => openStation(s.station, null), title: 'Departures from here' },
          h('span', { text: s.name }), h('span', { class: 'lb-ln-x' }, ...s.lines.slice(0, 5).map((l) => lineBadge(l, 'sm')))),
        here.length ? h('span', { class: 'lb-ln-here' }, ...here.map(vehChip)) : null));
    });
    const list = h('ol', { class: 'lb-ln-stops' }, ...items);
    list.style.setProperty('--c', v.ref.color);
    body.replaceChildren(summary, list, h('p', { class: 'lb-dep-foot', text: `Positions from the timetable and live VBB delays. Updated ${hhmm(v.at)}.` }));
  }

  function render() {
    const v = top();
    el.dataset.view = v.kind;
    const detail = v.kind !== 'results';
    backBtn.hidden = !detail;
    field.hidden = detail;
    titleBox.hidden = !detail;
    clearBtn.hidden = !input.value;
    if (v.kind !== 'results') { body.classList.remove('is-pending'); body.removeAttribute('aria-busy'); }
    if (v.kind === 'results') renderResults();
    else if (v.kind === 'station') renderStation(v);
    else renderLine(v);
    syncHighlight();
  }

  // ---------- data ----------
  async function runSearch() {
    clearTimeout(debounce);
    const my = ++seq;
    const c = map.getCenter();
    let r: SearchResults | null = null;
    try { r = await transitApi.search(input.value, [c.lng, c.lat]); } catch { r = null; }
    if (my !== seq) return; // a newer query was typed meanwhile: drop this (out-of-order) answer
    results = r;
    pending = false;
    if (top().kind === 'results') render();
    if (enterWhenDone) { enterWhenDone = false; body.querySelector<HTMLButtonElement>('.lb-sr-row')?.click(); }
  }
  /** The text changed: old results are no longer for it. */
  function markPending() {
    if (pending) return;
    pending = true;
    if (top().kind === 'results' && open) render();
  }
  async function refresh(v: View) {
    if (v.kind === 'station') {
      const d = await transitApi.departures(v.id, 24, 3600).catch(() => null);
      if (d) { v.data = d; v.hit = d.station; v.at = Date.now(); }
    } else if (v.kind === 'line') {
      const d = await transitApi.line(v.ref.key).catch(() => null);
      if (d) {
        v.data = d; v.at = Date.now();
        if (!v.fitted && top() === v) { v.fitted = true; fitLine(d); }
      }
    }
    if (top() === v && open) render();
  }

  function openStation(id: number, hit: StationHit | null) {
    const v: View = { kind: 'station', id, hit, data: null, mode: 'all', at: 0 };
    stack.push(v);
    render();
    void refresh(v).then(() => { if (v.hit) flyToStation(v.hit); });
    if (hit) flyToStation(hit);
    body.scrollTop = 0;
  }
  function openLine(l: LineRef) {
    const f = focus.get();
    const want = FOCUS_OF[l.mode];
    if (f !== 'all' && f !== want) focus.set('all');
    const v: View = { kind: 'line', ref: { key: l.key, name: l.name, mode: l.mode, color: l.color }, data: null, dir: 0, at: 0, fitted: false };
    stack.push(v);
    render();
    void refresh(v);
    body.scrollTop = 0;
  }
  function back() {
    if (stack.length > 1) stack.pop();
    render();
    const v = top();
    if (v.kind === 'results') { input.focus({ preventScroll: true }); void runSearch(); } else void refresh(v);
  }

  // ---------- open / close ----------
  function setOpen(on: boolean, keepState = false) {
    if (on === open) return;
    open = on;
    el.hidden = !on;
    if (on) {
      hiddenForCard = false;
      opts.closeOthers();
      el.classList.remove('is-in'); void el.offsetWidth; el.classList.add('is-in');
      render();
      if (top().kind === 'results') {
        void runSearch();
        // phones: no autofocus would mean no keyboard; with it the keyboard covers the sheet, which is what the user wants here
        requestAnimationFrame(() => input.focus({ preventScroll: true }));
      } else void refresh(top());
      clearInterval(timer);
      timer = window.setInterval(tick, 5000);
    } else {
      clearInterval(timer);
      if (!keepState) { stack = [{ kind: 'results' }]; hiddenForCard = false; }
      input.blur();
    }
    syncHighlight();
    opts.onOpenChange();
  }
  function tick() {
    const v = top();
    if (!open || v.kind === 'results') return;
    if (Date.now() - v.at > 15_000) void refresh(v); else render();
  }

  // ---------- events ----------
  input.addEventListener('input', () => {
    clearBtn.hidden = !input.value;
    markPending();
    clearTimeout(debounce);
    debounce = window.setTimeout(runSearch, 70);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (pending) { enterWhenDone = true; return; } // act on the results for what was typed, not the previous query
      body.querySelector<HTMLButtonElement>('.lb-sr-row')?.click();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      body.querySelector<HTMLButtonElement>('.lb-sr-row')?.focus();
    }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.target as HTMLElement).matches?.('.lb-sr-row')) {
      e.preventDefault();
      const rows = [...body.querySelectorAll<HTMLButtonElement>('.lb-sr-row')];
      const i = rows.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1);
      if (i < 0) input.focus(); else rows[Math.min(i, rows.length - 1)]?.focus();
    }
    if (e.key === 'Backspace' && top().kind !== 'results' && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); back(); }
  });
  clearBtn.addEventListener('click', () => { input.value = ''; input.focus(); clearBtn.hidden = true; markPending(); void runSearch(); });
  backBtn.addEventListener('click', back);
  closeBtn.addEventListener('click', () => setOpen(false));
  grab.addEventListener('click', () => el.classList.toggle('is-tall'));
  // phone keyboards: keep the sheet above the on-screen keyboard
  const vv = window.visualViewport;
  const lift = () => { if (vv) el.style.setProperty('--kb', `${Math.max(0, window.innerHeight - vv.height - vv.offsetTop)}px`); };
  vv?.addEventListener('resize', lift);
  vv?.addEventListener('scroll', lift);
  // a tap on a station marker (layers/feeds/stations.ts)
  window.addEventListener('lb:open-station', (e) => {
    const id = (e as CustomEvent<{ id: number }>).detail?.id;
    if (typeof id !== 'number') return;
    const t = top();
    if (open && t.kind === 'station' && t.id === id) return;
    if (!open) { stack = [{ kind: 'results' }]; setOpen(true); }
    openStation(id, null);
  });

  return {
    el,
    isOpen: () => open,
    open: () => {
      if (open) { if (top().kind === 'results') input.focus(); return; }
      setOpen(true);
    },
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    /** The vehicle card closed: if the search was tucked away for it (phones), bring it back as it was. */
    selectionCleared: () => { if (hiddenForCard && !open) setOpen(true); },
    deckLayers,
  };
}
