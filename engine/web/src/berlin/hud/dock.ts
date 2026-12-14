// The layer dock: the classic app's information-rich layer panel (web/src/ui/dock.ts), drawn into the engine's Layers
// drawer. Every layer with its live summary, freshness ("33 s" / stale / offline), an expandable legend and a switch,
// grouped Move / City / Nature / Sky, with quick filter chips. Built once; update() patches it in place once a second.
import { h } from '../../ui/dom.ts';
import { saveLayers } from '../../live/layers.ts';
import { GROUPS, type Group, type LayerInfo, type Status } from './stats.ts';
import { icon, setText, shortAgo, updatedAgo, fmtN } from './util.ts';

const STATUS_TEXT: Record<Status, string> = { live: 'Live', stale: 'Stale', error: 'Offline', waiting: 'Waiting', simulated: 'Simulated' };
const GROUP_ICON: Record<Group, string> = { Move: 'g-move', City: 'g-city', Nature: 'g-nature', Sky: 'g-sky' };
const FILTER_KEY = 'lb.hud.filter', OPEN_KEY = 'lb.hud.closed', EXP_KEY = 'lb.hud.expanded';
const load = <T>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

export interface DockOptions {
  /** after a switch flips: redraw what depends on layers (world glyphs, radar, overlays, feed) */
  changed: () => void;
  /** the engine's "Data sources" drawer */
  sources: () => void;
  /** the engine's About drawer (credits) */
  about: () => void;
  /** view switches kept from the engine's own Layers drawer */
  view: { name: string; get: () => boolean; set: (v: boolean) => void }[];
}

interface Card { id: string; el: HTMLElement; sw: HTMLElement; dot: HTMLElement; age: HTMLElement; sum: HTMLElement; st: HTMLElement; upd: HTMLElement; legend: HTMLElement; legendKey: string; info: LayerInfo }
interface Section { g: Group; el: HTMLElement; body: HTMLElement; count: HTMLElement; all: HTMLElement; cards: Card[] }

export function createDock(opts: DockOptions) {
  const cards = new Map<string, Card>(), sections = new Map<Group, Section>();
  let filter: Group | 'All' = load<Group | 'All'>(FILTER_KEY, 'All'); const closed = new Set<string>(load<string[]>(OPEN_KEY, [])), expanded = new Set<string>(load<string[]>(EXP_KEY, []));
  const total = h('span', { class: 'lbh-dock-count' });
  const chipN = new Map<string, HTMLElement>();
  const chips = (['All', ...GROUPS] as (Group | 'All')[]).map((g) => { const n = h('span', { class: 'lbh-chip-n' }); chipN.set(g, n); return h('button', { class: 'lbh-fchip', type: 'button', 'data-group': g, 'aria-pressed': 'false', onclick: () => setFilter(g) }, h('span', {}, g), n); });
  const rows = h('div', { class: 'lbh-dock-rows' });
  const view = h('section', { class: 'lbh-sec lbh-view' }, h('div', { class: 'lbh-sec-bar' }, h('span', { class: 'lbh-sec-head' }, icon('views', 'lb-ic lbh-gic'), h('span', { class: 'lbh-sec-name' }, 'View'))),
    h('div', { class: 'lbh-sec-body' }, ...opts.view.map((v) => { const s = sw(v.name, v.get()); s.addEventListener('click', () => { v.set(!v.get()); s.setAttribute('aria-checked', String(v.get())); }); return h('div', { class: 'lbh-vrow' }, s, h('span', {}, v.name)); })));
  // the header is the handle: a tap collapses the dock to it (or, on a phone, steps the bottom sheet); layout.ts decides
  const grip = h('i', { class: 'lbh-grip', 'aria-hidden': 'true' });
  const handle = h('button', { class: 'lbh-dock-handle', type: 'button', 'aria-expanded': 'true', 'aria-controls': 'lbh-dock-inner', title: 'Show or hide layers (L)' },
    grip, icon('layers', 'lb-ic'), h('h2', {}, 'Layers'), total, icon('chevron', 'lb-ic lbh-chev lbh-dock-chev'));
  const closeBtn = h('button', { class: 'lbh-dock-x', type: 'button', 'aria-label': 'Close layers', title: 'Close (L)' }, icon('close', 'lb-ic'));
  const inner = h('div', { class: 'lbh-dock-inner', id: 'lbh-dock-inner' },
    h('div', { class: 'lbh-dock-top' }, h('div', { class: 'lbh-fchips', role: 'group', 'aria-label': 'Filter layers by theme' }, ...chips)),
    h('div', { class: 'lbh-dock-scroll' }, rows, view),
    h('div', { class: 'lbh-dock-foot' },
      h('button', { class: 'lbh-textbtn', type: 'button', onclick: () => opts.sources() }, icon('info', 'lb-ic'), 'Data sources & status'),
      h('button', { class: 'lbh-textbtn', type: 'button', onclick: () => opts.about() }, 'Credits')));
  const el = h('div', { class: 'lbh-dock', role: 'region', 'aria-label': 'Map layers' }, h('div', { class: 'lbh-dock-bar' }, handle, closeBtn), inner);

  function sw(label: string, on: boolean) { return h('button', { class: 'lbh-switch', role: 'switch', type: 'button', 'aria-checked': String(on), 'aria-label': label }, h('i')); }
  function setFilter(g: Group | 'All') { filter = g; save(FILTER_KEY, g); chips.forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.group === g))); for (const s of sections.values()) s.el.hidden = (g !== 'All' && s.g !== g) || !s.cards.length; }

  function section(g: Group): Section {
    let s = sections.get(g); if (s) return s;
    const count = h('span', { class: 'lbh-sec-count' }), all = sw(`All ${g} layers`, false), body = h('div', { class: 'lbh-sec-body' });
    const head = h('button', { class: 'lbh-sec-head', type: 'button', 'aria-expanded': String(!closed.has(g)) }, icon(GROUP_ICON[g], 'lb-ic lbh-gic'), h('span', { class: 'lbh-sec-name' }, g), count, icon('chevron', 'lb-ic lbh-chev'));
    const sec = h('section', { class: 'lbh-sec' + (closed.has(g) ? ' is-closed' : ''), 'data-group': g }, h('div', { class: 'lbh-sec-bar' }, head, all), body);
    head.addEventListener('click', () => { const c = sec.classList.toggle('is-closed'); head.setAttribute('aria-expanded', String(!c)); if (c) closed.add(g); else closed.delete(g); save(OPEN_KEY, [...closed]); });
    all.addEventListener('click', () => { const cs = s!.cards, on = !cs.every((c) => c.info.layer.on); for (const c of cs) c.info.layer.on = on; saveLayers(); opts.changed(); paint(); });
    s = { g, el: sec, body, count, all, cards: [] }; sections.set(g, s);
    // keep the sections in group order
    const after = GROUPS.slice(GROUPS.indexOf(g) + 1).map((x) => sections.get(x)?.el).find(Boolean); rows.insertBefore(sec, after ?? null);
    return s;
  }

  function card(info: LayerInfo): Card {
    const l = info.layer, id = 'lbh-l-' + l.id.replace(/[^a-z0-9_-]/gi, '_');
    const s = sw(l.name, l.on), dot = h('i', { class: 'lbh-dot' }), age = h('span', { class: 'lbh-age' }), sum = h('p', { class: 'lbh-sum' });
    const st = h('span', { class: 'lbh-st' }), upd = h('span', { class: 'lbh-upd' }), legend = h('ul', { class: 'lbh-legend' });
    const exp = h('button', { class: 'lbh-exp', type: 'button', 'aria-expanded': 'false', 'aria-controls': id + '-more', 'aria-label': `Details for ${l.name}` }, icon('chevron', 'lb-ic lbh-chev'));
    const el = h('article', { class: 'lbh-layer', id },
      h('div', { class: 'lbh-layer-head' }, s, h('div', { class: 'lbh-layer-text' }, h('h3', {}, h('span', { class: 'lbh-lname' }, l.name), h('span', { class: 'lbh-lstat' }, dot, age)), sum), exp),
      h('div', { class: 'lbh-more', id: id + '-more' }, h('p', { class: 'lbh-stline' }, st, upd), legend));
    el.style.setProperty('--hue', l.color);
    s.addEventListener('click', () => { l.on = !l.on; saveLayers(); opts.changed(); paint(); });
    const setExp = (o: boolean) => { el.classList.toggle('is-open', o); exp.setAttribute('aria-expanded', String(o)); };
    setExp(expanded.has(l.id));
    exp.addEventListener('click', () => { const o = !el.classList.contains('is-open'); setExp(o); if (o) expanded.add(l.id); else expanded.delete(l.id); save(EXP_KEY, [...expanded]); });
    // a tap on the text opens the details too (a bigger target than the chevron on a phone)
    el.querySelector('.lbh-layer-text')!.addEventListener('click', () => exp.click());
    return { id: l.id, el, sw: s, dot, age, sum, st, upd, legend, legendKey: '', info };
  }

  let last: LayerInfo[] = [];
  function paint(now = Date.now()) {
    let on = 0, n = 0; const per = new Map<string, number>();
    for (const c of cards.values()) {
      const i = c.info, l = i.layer; n++; if (l.on) { on++; per.set(i.group, (per.get(i.group) ?? 0) + 1); }
      c.el.dataset.status = i.status; c.el.classList.toggle('is-off', !l.on); c.sw.setAttribute('aria-checked', String(l.on));
      c.dot.title = i.error ? `${STATUS_TEXT[i.status]}: ${i.error}` : STATUS_TEXT[i.status];
      setText(c.age, i.status === 'error' ? 'offline' : i.status === 'simulated' ? 'sim' : i.status === 'waiting' || i.updated == null ? '' : shortAgo(i.updated, now) + (i.status === 'stale' ? ' · stale' : ''));
      setText(c.sum, i.summary); c.sum.title = i.summary;
      setText(c.st, STATUS_TEXT[i.status]);
      setText(c.upd, i.status === 'error' ? ` · ${i.error ?? 'feed unreachable, retrying'}` : i.status === 'simulated' ? ' · not live data' : ` · ${updatedAgo(i.updated, now)}${i.error && i.status === 'stale' ? ` (${i.error})` : ''}`);
      const key = JSON.stringify(i.legend.map((x) => [x.color, x.label]));
      if (key !== c.legendKey) {
        c.legendKey = key;
        c.legend.replaceChildren(...i.legend.map((x) => { const swc = h('i', { class: 'lbh-swatch' }); swc.style.background = x.color; return h('li', {}, swc, h('span', { class: 'lbh-lg-label' }, x.label), h('span', { class: 'lbh-lg-n' })); }));
      }
      i.legend.forEach((x, k) => setText(c.legend.children[k]?.lastElementChild, x.count == null ? '' : fmtN(x.count)));
      c.legend.hidden = !i.legend.length;
    }
    for (const s of sections.values()) { const k = per.get(s.g) ?? 0; setText(s.count, `${k} of ${s.cards.length} on`); s.all.setAttribute('aria-checked', k === 0 ? 'false' : k === s.cards.length ? 'true' : 'mixed'); setText(chipN.get(s.g), String(k)); }
    setText(chipN.get('All'), String(on)); setText(total, `${on} of ${n} on`);
  }

  /** New figures from stats.ts: add cards for layers that appeared, then patch everything. */
  function update(infos: LayerInfo[]) {
    last = infos;
    for (const i of infos) {
      let c = cards.get(i.layer.id);
      if (!c) { c = card(i); cards.set(i.layer.id, c); const s = section(i.group); s.cards.push(c); s.body.append(c.el); }
      c.info = i;
    }
    setFilter(filter); paint();
  }
  return { el, handle, closeBtn, inner, update, repaint: () => update(last), setFilter };
}
