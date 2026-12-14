// Layer dock: quick filter chips, collapsible sections per group, compact layer cards that expand
// to show status, stats (pinnable to the stat strip) and legend.
import { h, setText, ago } from './dom.ts';
import { icon } from './icons.ts';
import { GROUPS, groupOf, hueOf, isPinned, onPinsChange, pinKey, togglePin, type Group } from './layerinfo.ts';
import type { LayerController, LayerMeta } from '../core/types.ts';
import { saveLayerPref } from '../core/layer-prefs.ts';

type Status = 'live' | 'stale' | 'error' | 'waiting' | 'simulated';
const STATUS_TEXT: Record<Status, string> = { live: 'Live', stale: 'Stale', error: 'Offline', waiting: 'Waiting', simulated: 'Simulated' };
const GROUP_ICON: Record<Group, string> = { Move: 'g-move', City: 'g-city', Nature: 'g-nature', Sky: 'g-sky' };
const FILTER_KEY = 'lb-hud-filter';

function status(m: LayerMeta): Status {
  if (m.simulated) return 'simulated';
  if (m.error && m.updated == null) return 'error';
  if (m.updated == null) return 'waiting';
  if (m.stale || m.error) return 'stale';
  return 'live';
}

function shortAgo(ms: number | null, now: number): string {
  if (ms == null) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

const fmt = (v: number | string) => (typeof v === 'number' ? v.toLocaleString('en-US') : v);

/** A hue too light or too grey to tell an "on" switch from an "off" one (e.g. the Wall's #c7c9ce). */
export function isDullHue(c: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const sat = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return sat < 0.25 || l > 0.82 || l < 0.18;
}

function layerCard(c: LayerController, onToggle: () => void) {
  const id = `lb-layer-${c.id.replace(/[^a-z0-9_-]/gi, '_')}`;
  const sw = h('button', { class: 'lb-switch', role: 'switch', type: 'button', 'aria-checked': String(c.visible), 'aria-labelledby': `${id}-name` }, h('i'));
  const dot = h('i', { class: 'lb-dot' });
  const age = h('span', { class: 'lb-age' });
  const expand = h('button', { class: 'lb-expand', type: 'button', 'aria-expanded': 'false', 'aria-controls': `${id}-more`, 'aria-label': `Details for ${c.label}` }, icon('chevron', 'lb-ic lb-ic--chev'));
  const summary = h('p', { class: 'lb-summary' });
  const statusLine = h('p', { class: 'lb-status-line' }, h('span', { class: 'lb-status-text' }), h('span', { class: 'lb-updated' }));
  const statList = h('ul', { class: 'lb-statlist', 'aria-label': 'Figures' });
  const legendList = h('ul', { class: 'lb-legend' });
  const more = h('div', { class: 'lb-more', id: `${id}-more` }, h('div', { class: 'lb-more-inner' }, statusLine, statList, legendList));
  const card = h('article', { class: 'lb-layer', id },
    h('div', { class: 'lb-layer-head' },
      sw,
      h('div', { class: 'lb-layer-text' },
        h('h3', { class: 'lb-layer-name', id: `${id}-name` }, h('span', { text: c.label }), h('span', { class: 'lb-layer-status' }, dot, age)),
        summary),
      expand),
    more,
  );
  // optional extra switches under the card (LayerController.presets, e.g. the Wall's "Divided Berlin view")
  const presets = (c.presets ?? []).map((p) => {
    const psw = h('button', { class: 'lb-switch lb-switch--mini', role: 'switch', type: 'button', 'aria-checked': String(p.active()), 'aria-label': p.label }, h('i'));
    psw.addEventListener('click', () => { p.toggle(); onToggle(); });
    const row = h('div', { class: 'lb-preset', title: p.hint ?? '' }, psw, h('span', { class: 'lb-preset-label', text: p.label }));
    return { p, psw, row };
  });
  if (presets.length) card.append(h('div', { class: 'lb-presets' }, ...presets.map((x) => x.row)));
  const hue = hueOf(c);
  card.style.setProperty('--hue', hue);
  card.classList.toggle('is-dullhue', isDullHue(hue));

  sw.addEventListener('click', () => { c.setVisible(!c.visible); saveLayerPref(c.id, c.visible); onToggle(); });
  const setOpen = (open: boolean) => { card.classList.toggle('is-open', open); expand.setAttribute('aria-expanded', String(open)); };
  expand.addEventListener('click', () => setOpen(!card.classList.contains('is-open')));

  let legendKey = '';
  let statKey = '';
  const statRows = new Map<string, { value: HTMLElement; pin: HTMLButtonElement }>();
  const renderStats = (stats: [string, number | string][]) => {
    const key = stats.map(([l]) => l).join('|');
    if (key !== statKey) {
      statKey = key;
      statRows.clear();
      statList.replaceChildren(...stats.map(([label]) => {
        const k = pinKey(c.id, label);
        const value = h('span', { class: 'lb-statlist-v' });
        const pin = h('button', { class: 'lb-pin', type: 'button', 'aria-label': `Pin ${label} to the top bar`, title: 'Pin to the top bar', onclick: () => togglePin(k) }, icon('pin'));
        statRows.set(label, { value, pin });
        return h('li', {}, h('span', { class: 'lb-statlist-k', text: label }), value, pin);
      }));
    }
    for (const [label, v] of stats) {
      const r = statRows.get(label)!;
      setText(r.value, String(fmt(v)));
      const on = isPinned(pinKey(c.id, label));
      r.pin.setAttribute('aria-pressed', String(on));
      r.pin.title = on ? 'Unpin from the top bar' : 'Pin to the top bar';
    }
    statList.hidden = stats.length === 0;
  };

  const update = (now: number) => {
    const m = c.meta();
    const s = status(m);
    card.dataset.status = s;
    card.classList.toggle('is-off', !c.visible);
    sw.setAttribute('aria-checked', String(c.visible));
    for (const x of presets) x.psw.setAttribute('aria-checked', String(x.p.active()));
    dot.title = m.error ? `${STATUS_TEXT[s]}: ${m.error}` : STATUS_TEXT[s];
    setText(age, s === 'error' ? 'offline' : s === 'waiting' ? '' : s === 'simulated' ? 'sim' : shortAgo(m.updated, now));
    setText(summary, m.summary || (s === 'waiting' ? 'Waiting for the first update' : ''));
    summary.title = m.summary || '';
    setText(statusLine.firstChild as Element, STATUS_TEXT[s]);
    setText(statusLine.lastChild as Element, s === 'error' ? (m.error ? String(m.error) : 'Feed unreachable, retrying') : s === 'simulated' ? 'not live data' : ago(m.updated, now));
    renderStats(Object.entries(m.stats ?? {}));
    const legend = m.legend ?? [];
    const key = JSON.stringify(legend);
    if (key !== legendKey) {
      legendKey = key;
      legendList.replaceChildren(...legend.map((l) => {
        const swatch = h('i', { class: 'lb-swatch' });
        swatch.style.background = l.color;
        return h('li', {}, swatch, h('span', { class: 'lb-legend-label', text: l.label }), l.count == null ? null : h('span', { class: 'lb-legend-count', text: l.count.toLocaleString('en-US') }));
      }));
      legendList.hidden = legend.length === 0;
    }
  };
  return { c, card, update };
}

function section(group: Group, cards: ReturnType<typeof layerCard>[], onToggle: () => void) {
  const gid = `lb-sec-${group.toLowerCase()}`;
  const count = h('span', { class: 'lb-sec-count' });
  const head = h('button', { class: 'lb-sec-head', type: 'button', 'aria-expanded': 'true', 'aria-controls': `${gid}-body` },
    icon(GROUP_ICON[group], 'lb-ic lb-ic--group'), h('span', { class: 'lb-sec-name', text: group }), count, icon('chevron', 'lb-ic lb-ic--chev'));
  const all = h('button', { class: 'lb-switch lb-switch--mini', role: 'switch', type: 'button', 'aria-label': `All ${group} layers` }, h('i'));
  const body = h('div', { class: 'lb-sec-body', id: `${gid}-body` }, ...cards.map((x) => x.card));
  const el = h('section', { class: 'lb-sec', id: gid, 'data-group': group }, h('div', { class: 'lb-sec-bar' }, head, all), body);
  head.addEventListener('click', () => {
    const open = el.classList.toggle('is-closed') === false;
    head.setAttribute('aria-expanded', String(open));
  });
  all.addEventListener('click', () => {
    const on = !cards.every((x) => x.c.visible);
    cards.forEach((x) => { if (x.c.visible !== on) x.c.setVisible(on); saveLayerPref(x.c.id, on); });
    onToggle();
  });
  const update = () => {
    const n = cards.filter((x) => x.c.visible).length;
    setText(count, `${n} of ${cards.length} on`);
    all.setAttribute('aria-checked', n === 0 ? 'false' : n === cards.length ? 'true' : 'mixed');
    return n;
  };
  return { el, group, update, cards };
}

export function createDock(controllers: LayerController[], opts: { onToggle: () => void; onCredits: () => void; onShortcuts: () => void; onOpenChange?: (open: boolean) => void }) {
  const cards = controllers.map((c) => layerCard(c, opts.onToggle));
  const sections = GROUPS.map((g) => section(g, cards.filter((x) => groupOf(x.c) === g), opts.onToggle)).filter((s) => s.cards.length > 0);

  const handle = h('button', { class: 'lb-dock-handle', type: 'button', 'aria-expanded': 'true', 'aria-controls': 'lb-dock-inner', title: 'Show or hide layers (L)' },
    icon('layers'), h('span', { class: 'lb-dock-title', text: 'Layers' }), h('span', { class: 'lb-dock-count' }), icon('chevron', 'lb-ic lb-ic--chev'));
  const closeBtn = h('button', { class: 'lb-iconbtn lb-dock-close', type: 'button', 'aria-label': 'Close layers' }, icon('close'));
  const count = handle.querySelector<HTMLElement>('.lb-dock-count')!;

  // Quick filter chips: All + one per group present.
  let filter: Group | 'All' = (() => { try { const v = localStorage.getItem(FILTER_KEY); return (GROUPS as string[]).includes(v ?? '') ? (v as Group) : 'All'; } catch { return 'All'; } })();
  const chipCounts = new Map<string, HTMLElement>();
  const chips = (['All', ...sections.map((s) => s.group)] as (Group | 'All')[]).map((g) => {
    const n = h('span', { class: 'lb-chip-n' });
    chipCounts.set(g, n);
    return h('button', { class: 'lb-chip', type: 'button', 'data-group': g, 'aria-pressed': 'false', onclick: () => setFilter(g) }, h('span', { text: g }), n);
  });
  const chipRow = h('div', { class: 'lb-chips', role: 'group', 'aria-label': 'Filter layers by theme' }, ...chips);
  const setFilter = (g: Group | 'All') => {
    filter = sections.some((s) => s.group === g) ? g : 'All';
    try { localStorage.setItem(FILTER_KEY, filter); } catch { /* ignore */ }
    chips.forEach((ch) => ch.setAttribute('aria-pressed', String(ch.dataset.group === filter)));
    sections.forEach((s) => { s.el.hidden = filter !== 'All' && s.group !== filter; });
    scroller.scrollTop = 0;
    edges();
  };

  const scroller = h('div', { class: 'lb-dock-rows', id: 'lb-dock-rows' }, ...sections.map((s) => s.el));
  const edges = () => {
    const top = scroller.scrollTop > 2;
    const bottom = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2;
    scroller.classList.toggle('fade-top', top);
    scroller.classList.toggle('fade-bottom', bottom);
  };
  scroller.addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(edges).observe(scroller);

  const foot = h('div', { class: 'lb-dock-foot' },
    h('button', { class: 'lb-textbtn', type: 'button', onclick: opts.onCredits }, icon('info'), 'Data & credits'),
    h('button', { class: 'lb-textbtn lb-textbtn--quiet lb-dock-keys', type: 'button', onclick: opts.onShortcuts, 'aria-label': 'Keyboard shortcuts', title: 'Keyboard shortcuts (?)' }, icon('keyboard'), h('kbd', { text: '?' })),
  );
  const el = h('nav', { class: 'lb-dock lb-glass', 'aria-label': 'Map layers' },
    h('div', { class: 'lb-dock-bar' }, handle, closeBtn), h('div', { class: 'lb-dock-inner', id: 'lb-dock-inner' }, chipRow, scroller, foot));

  // Phones (portrait): the panel is a bottom sheet over a scrim. Open from the rail's Layers button; close with ✕,
  // a tap on the scrim, a tap on the handle or a swipe down on the handle.
  const sheetMq = window.matchMedia('(max-width: 699px)');
  const isSheet = () => sheetMq.matches;
  const scrim = h('div', { class: 'lb-scrim', 'aria-hidden': 'true', hidden: true });
  const isOpen = () => !el.classList.contains('is-collapsed');
  const setOpen = (open: boolean) => {
    el.classList.toggle('is-collapsed', !open);
    handle.setAttribute('aria-expanded', String(open));
    el.style.transform = '';
    scrim.hidden = !(open && isSheet());
    if (open) requestAnimationFrame(edges);
    opts.onOpenChange?.(open);
  };
  handle.addEventListener('click', () => {
    if (suppressClick) { suppressClick = false; return; }
    setOpen(!isOpen());
  });
  closeBtn.addEventListener('click', () => setOpen(false));
  scrim.addEventListener('click', () => setOpen(false));
  sheetMq.addEventListener('change', () => { scrim.hidden = !(isOpen() && isSheet()); });

  // ---------- swipe down to close (pointer events: works for touch, pen and mouse) ----------
  let drag: { id: number; y0: number; h: number; moved: boolean; samples: [number, number][] } | null = null;
  let suppressClick = false;
  handle.addEventListener('pointerdown', (e) => {
    if (!isSheet() || !isOpen() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag = { id: e.pointerId, y0: e.clientY, h: el.offsetHeight, moved: false, samples: [[e.timeStamp, e.clientY]] };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y0;
    if (!drag.moved && Math.abs(dy) < 6) return;
    drag.moved = true;
    el.classList.add('is-dragging');
    // Down follows the finger; up resists (the sheet is already as tall as it gets).
    el.style.transform = `translateY(${dy > 0 ? dy : dy / 5}px)`;
    drag.samples.push([e.timeStamp, e.clientY]);
    if (drag.samples.length > 6) drag.samples.shift();
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    el.classList.remove('is-dragging');
    if (!d.moved) return; // a tap: the click handler toggles
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 400);
    const dy = e.clientY - d.y0;
    const [t0, y0] = d.samples[0];
    const v = (e.clientY - y0) / Math.max(1, e.timeStamp - t0); // px/ms, + = downwards
    if (e.type !== 'pointercancel' && (dy > d.h * 0.25 || (v > 0.45 && dy > 12))) setOpen(false);
    else el.style.transform = '';
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  // Phones start with the map clear; desktops with the panel open.
  if (isSheet() || window.matchMedia('(max-height: 500px) and (orientation: landscape)').matches) setOpen(false);
  onPinsChange(() => update());

  const update = (now = Date.now()) => {
    cards.forEach((r) => r.update(now));
    let total = 0;
    for (const s of sections) {
      const n = s.update();
      total += n;
      setText(chipCounts.get(s.group)!, String(n));
    }
    setText(chipCounts.get('All')!, String(total));
    setText(count, `${total} of ${controllers.length} on`);
  };
  setFilter(filter);
  update();
  return { el, scrim, update, isOpen, toggle: () => setOpen(!isOpen()), setOpen };
}
