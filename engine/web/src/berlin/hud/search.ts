// Search: stations and lines from the transit worker (shared/transit-search.ts), landmarks and places from the city,
// and what is moving (lines, flights). A station opens its live departure board (board.ts); a line its stops in order
// with the vehicles on it now. Drawn into the engine's Search drawer; the transit bar's field types into it.
import { h } from '../../ui/dom.ts';
import { MOVING, type Entity } from '../../../../shared/model.ts';
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { cleanStop, matchScore, words, type LineRef, type LineResult, type SearchResults, type StationHit } from '../../../../../shared/transit-search.ts';
import { kindLabel } from '../../../../../shared/transit.ts';
import { createBoard } from './board.ts';
import { MODE_NAME, delayInfo, icon, lineBadge, setText } from './util.ts';

export interface Place { n: string; k: string; x: number; z: number; w: number }
export interface SearchOptions {
  places: () => Place[];
  entities: () => Iterable<Entity>;
  /** pick a thing on the map (the App's select, flying there) */
  select: (id: string) => void;
  place: (p: Place) => void;
  /** go to a station: its marker if it has one, else its point */
  station: (s: { id: number; name: string; lon: number; lat: number }) => void;
  pick: Parameters<typeof createBoard>[1]['pick'];
  close: () => void;
}
type View = { k: 'results' } | { k: 'station'; id: number; hit: StationHit | null } | { k: 'line'; ref: LineRef; data: LineResult | null; dir: number };

export function createSearch(o: SearchOptions) {
  const input = h('input', { type: 'search', class: 'lbh-sinput', placeholder: 'Station, line, landmark or flight', autocomplete: 'off', spellcheck: false, 'aria-label': 'Search stations, lines and places', enterkeyhint: 'search' }) as HTMLInputElement;
  const back = h('button', { class: 'lbh-iconbtn', type: 'button', 'aria-label': 'Back to results', hidden: true, onclick: () => go({ k: 'results' }) }, icon('back', 'lb-ic'));
  const head = h('div', { class: 'lbh-shead' }, back, h('label', { class: 'lbh-sfield' }, icon('search', 'lb-ic'), input));
  const title = h('div', { class: 'lbh-stitle', hidden: true }), body = h('div', { class: 'lbh-sbody' });
  const el = h('div', { class: 'lbh-search' }, head, title, body);
  let view: View = { k: 'results' }, seq = 0, res: SearchResults | null = null, lineTimer = 0;
  const boards = new Map<number, ReturnType<typeof createBoard>>();

  function go(v: View) { view = v; clearInterval(lineTimer); back.hidden = v.k === 'results'; title.hidden = v.k === 'results'; el.dataset.view = v.k; render(); if (v.k === 'line') { void loadLine(v); lineTimer = window.setInterval(() => { if (!el.isConnected) { clearInterval(lineTimer); return; } if (view === v) void loadLine(v); }, 15e3); } }

  const secHead = (t: string) => h('h3', { class: 'lbh-shd' }, t);
  function results() {
    const q = input.value.trim(), qw = words(q), kids: Node[] = [];
    if (!q) { kids.push(h('p', { class: 'lbh-hint' }, 'Find a station for its live departures, a line (U6, S41, M10, 100) to see where its vehicles are, a landmark or a flight.')); }
    if (res && res.q === q) {
      if (res.lines.length) kids.push(secHead('Lines'), ...res.lines.slice(0, 6).map((l) => h('button', { class: 'lbh-sr', type: 'button', onclick: () => go({ k: 'line', ref: l, data: null, dir: 0 }) }, lineBadge(l.name, l.mode, l.color, 'md'), h('span', { class: 'lbh-sr-main' }, h('span', { class: 'lbh-sr-n' }, l.replacement ? `Replacement bus ${l.name}` : `${MODE_NAME[l.mode]} ${l.name}`), h('span', { class: 'lbh-sr-s' }, l.ends)), icon('chevron', 'lb-ic lbh-sr-chev'))));
      if (res.stations.length) kids.push(secHead(q ? 'Stations' : 'Stations near the view'), ...res.stations.slice(0, 8).map((s) => h('button', { class: 'lbh-sr', type: 'button', onclick: () => go({ k: 'station', id: s.id, hit: s }) }, icon(s.modes.includes('ubahn') ? 'ubahn' : s.modes.includes('sbahn') ? 'sbahn' : s.modes.includes('tram') ? 'tram' : 'bus', 'lb-ic lbh-sr-ic'), h('span', { class: 'lbh-sr-main' }, h('span', { class: 'lbh-sr-n' }, s.name), h('span', { class: 'lbh-sr-badges' }, ...s.lines.slice(0, 8).map((l) => lineBadge(l.name, l.mode, l.color, 'sm')), s.lines.length > 8 ? h('span', { class: 'lbh-sr-s' }, ` +${s.lines.length - 8}`) : null)), s.dist != null ? h('span', { class: 'lbh-sr-s' }, `${Math.round(s.dist)} m`) : icon('chevron', 'lb-ic lbh-sr-chev'))));
    }
    if (qw.length) {
      // landmarks, museums, markets and places of the city; flights and vehicles by callsign or line
      const hits: { n: string; s: string; w: number; f: () => void }[] = [];
      for (const p of o.places()) { const w = matchScore(words(p.n), qw); if (w > 0) hits.push({ n: p.n, s: p.k, w: w * (1 + p.w * 0.3), f: () => o.place(p) }); }
      for (const e of o.entities()) {
        const pp = e.props as any;
        if (e.kind === 'place' || e.kind === 'aircraft' || e.kind === 'helicopter') { const w = Math.max(matchScore(words(e.label), qw), pp.callsign ? matchScore(words(String(pp.callsign)), qw) : 0); if (w > 0) hits.push({ n: e.label, s: e.kind === 'place' ? String(pp.kick ?? 'Place') : [pp.typeName, pp.from && pp.to ? `${pp.from} → ${pp.to}` : null].filter(Boolean).join(' · ') || 'Aircraft', w: w * (e.kind === 'place' ? 1.2 : 1), f: () => o.select(e.id) }); }
      }
      const seen = new Set<string>(); const top = hits.sort((a, b) => b.w - a.w).filter((x) => (seen.has(x.n) ? false : (seen.add(x.n), true))).slice(0, 8);
      if (top.length) kids.push(secHead('Places & flights'), ...top.map((x) => h('button', { class: 'lbh-sr', type: 'button', onclick: () => { o.close(); x.f(); } }, icon('locate', 'lb-ic lbh-sr-ic'), h('span', { class: 'lbh-sr-main' }, h('span', { class: 'lbh-sr-n' }, x.n), h('span', { class: 'lbh-sr-s' }, x.s)))));
    }
    if (q && !kids.length) kids.push(h('p', { class: 'lbh-empty' }, res && res.q === q ? 'No match.' : 'Searching…'));
    body.replaceChildren(...kids);
  }

  function station(v: Extract<View, { k: 'station' }>) {
    let b = boards.get(v.id); if (!b) { b = createBoard(v.id, { pick: o.pick }); boards.set(v.id, b); if (boards.size > 6) { const [k, old] = boards.entries().next().value!; old.stop(); boards.delete(k); } }
    b.start(); const hit = v.hit ?? b.station();
    title.replaceChildren(...[h('div', { class: 'lbh-st-head' }, h('h2', {}, hit?.name ?? 'Station'), h('div', { class: 'lbh-sr-badges' }, ...(hit?.lines ?? []).slice(0, 14).map((l) => lineBadge(l.name, l.mode, l.color, 'sm')))),
      hit ? h('button', { class: 'lbh-textbtn', type: 'button', onclick: () => o.station(hit) }, icon('locate', 'lb-ic'), 'On the map') : null].filter((x): x is HTMLButtonElement | HTMLDivElement => !!x));
    body.replaceChildren(b.el);
  }

  async function loadLine(v: Extract<View, { k: 'line' }>) { const d = await transitApi.line(v.ref.key).catch(() => null); if (d && view === v) { v.data = d; render(); } }
  function line(v: Extract<View, { k: 'line' }>) {
    const d = v.data, dir = d?.directions[v.dir];
    title.replaceChildren(...[h('div', { class: 'lbh-st-head' }, h('h2', {}, lineBadge(v.ref.name, v.ref.mode, v.ref.color, 'lg'), ' ', dir ? `→ ${cleanStop(dir.headsign)}` : kindLabel(v.ref.mode, v.ref.name)), d ? h('p', { class: 'lbh-sr-s' }, `${d.vehicles.filter((x) => x.dir === v.dir).length} on the way in this direction`) : null),
      d && d.directions.length > 1 ? h('button', { class: 'lbh-iconbtn', type: 'button', 'aria-label': 'Other direction', title: 'Other direction', onclick: () => { v.dir = 1 - v.dir; render(); } }, icon('swap', 'lb-ic')) : null].filter((x): x is HTMLButtonElement | HTMLDivElement => !!x));
    if (!d || !dir) { body.replaceChildren(h('p', { class: 'lbh-empty' }, 'Loading the line…')); return; }
    const vs = d.vehicles.filter((x) => x.dir === v.dir), now = d.now;
    body.replaceChildren(h('ol', { class: 'lbh-ln', style: `--c:${v.ref.color}` }, ...dir.stops.map((s, i) => {
      const here = vs.filter((x) => x.idx === i);
      return h('li', { class: here.length ? 'has-veh' : '' }, h('i'),
        h('button', { class: 'lbh-ln-stop', type: 'button', onclick: () => go({ k: 'station', id: s.station, hit: null }) }, cleanStop(s.name)),
        ...here.map((x) => { const di = delayInfo(x.delay); return h('button', { class: 'lbh-ln-veh', type: 'button', title: 'Show this vehicle', onclick: () => { o.close(); o.select('transit:' + x.key); } }, icon(v.ref.mode === 'bus' ? 'bus' : v.ref.mode === 'tram' ? 'tram' : 'ubahn', 'lb-ic'), x.at ? 'at the stop' : `in ${Math.max(0, Math.round((x.eta - now) / 60))} min`, h('span', { class: `lbh-chip ${di.cls}` }, di.text)); }));
    })));
  }

  function render() { if (view.k === 'results') results(); else if (view.k === 'station') station(view); else line(view); }
  let near: [number, number] | undefined;
  async function run() {
    const q = input.value.trim(), my = ++seq;
    if (view.k !== 'results') go({ k: 'results' }); else results();
    const r = await transitApi.search(q, q ? undefined : near).catch(() => null);
    if (my !== seq) return; res = r ?? { q, lines: [], stations: [] }; res.q = q; if (view.k === 'results') results();
  }
  let t = 0; input.addEventListener('input', () => { clearTimeout(t); t = window.setTimeout(run, 120); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') (body.querySelector('button.lbh-sr') as HTMLElement | null)?.click(); if (e.key === 'ArrowDown') { e.preventDefault(); (body.querySelector('button') as HTMLElement | null)?.focus(); } if (e.key === 'Escape') o.close(); });
  return {
    el, input,
    /** Called when the drawer opens: fresh results for the query (stations near the view when it is empty). */
    open(q?: string, at?: [number, number]) { near = at; if (q != null) input.value = q; go({ k: 'results' }); void run(); },
    openStation(id: number) { go({ k: 'station', id, hit: null }); },
    setQuery(q: string) { input.value = q; void run(); },
    focus() { input.focus({ preventScroll: true }); },
    hint: (s: string) => setText(body.querySelector('.lbh-hint'), s),
    isMoving: (e: Entity) => MOVING.has(e.kind),
  };
}
