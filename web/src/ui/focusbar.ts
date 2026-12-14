// Right-hand rail: one-tap focus views (All · Bus · Tram · U-Bahn · S-Bahn · Bikes), the layer panel and a
// "More" menu (fly to, fly-through, 2D/3D, north, tutorial, credits). Plus the "Showing buses · 312 live · ✕" pill.
import { h, setText } from './dom.ts';
import { icon } from './icons.ts';
import { FOCUS_VIEWS, focus, focusView, type FocusId } from '../core/focus.ts';
import type { LayerController } from '../core/types.ts';
import type { createCamera } from './camera.ts';

const ICON: Record<FocusId, string> = { all: 'all', bus: 'bus', tram: 'tram', ubahn: 'ubahn', sbahn: 'sbahn', bikes: 'bike' };
/** Short rail labels (the contract's labels are for the pill and tooltips). */
const SHORT: Partial<Record<FocusId, string>> = { sbahn: 'S-Bahn' };
/** What the pill calls the things on screen. */
const NOUN: Record<FocusId, string> = { all: 'everything', bus: 'buses', tram: 'trams', ubahn: 'U-Bahn trains', sbahn: 'S-Bahn & trains', bikes: 'bikes' };

type Camera = ReturnType<typeof createCamera>;

export interface RailOptions {
  onSearch: () => void;
  searchOpen: () => boolean;
  onLayers: () => void;
  layersOpen: () => boolean;
  onTutorial: () => void;
  onCredits: () => void;
  onShortcuts: () => void;
  /** Guided tours & viewpoints panel (ui/tours.ts). */
  onTours?: () => void;
  /** "Near me" card (ui/nearby.ts). */
  onNearby?: () => void;
  /** Ambient mode (ui/ambient.ts). */
  onAmbient?: () => void;
}

export function createRail(camera: Camera, opts: RailOptions) {
  const btn = (cls: string, ic: string | Node, label: string, attrs: Record<string, string> = {}) =>
    h('button', { class: `lb-rail-btn ${cls}`, type: 'button', ...attrs },
      typeof ic === 'string' ? icon(ic, 'lb-ic lb-rail-ic') : ic, h('span', { class: 'lb-rail-label', text: label }));

  const views = FOCUS_VIEWS.map((v) => {
    const b = btn('lb-rail-view', ICON[v.id], SHORT[v.id] ?? v.label, {
      'data-focus': v.id, 'aria-pressed': 'false', title: v.id === 'all' ? 'Show everything' : `Show only ${v.label}`,
    });
    b.style.setProperty('--view', v.color);
    // Tapping the active view again goes back to everything.
    b.addEventListener('click', () => focus.set(focus.get() === v.id ? 'all' : v.id));
    return b;
  });
  const layersBtn = btn('lb-rail-layers', 'layers', 'Layers', { 'aria-expanded': 'false', 'aria-controls': 'lb-dock-inner', title: 'Layers (L)' });
  layersBtn.addEventListener('click', () => { closeMenu(); opts.onLayers(); });
  const moreBtn = btn('lb-rail-more', 'more', 'More', { 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'lb-menu', title: 'Views, fly-through, help' });

  const searchBtn = btn('lb-rail-search', 'search', 'Search', { 'aria-expanded': 'false', title: 'Search stations and lines (/)' });
  searchBtn.addEventListener('click', () => { closeMenu(); opts.onSearch(); });

  const el = h('nav', { class: 'lb-rail lb-glass', 'aria-label': 'Map views' },
    searchBtn,
    h('span', { class: 'lb-rail-sep', 'aria-hidden': 'true' }),
    h('div', { class: 'lb-rail-group', role: 'group', 'aria-label': 'Show only' }, ...views),
    h('span', { class: 'lb-rail-sep', 'aria-hidden': 'true' }),
    layersBtn, moreBtn);

  // ---------- More menu ----------
  const tile = (ic: Node, label: string, onClick: () => void, title: string) =>
    h('button', { class: 'lb-menu-tile', type: 'button', title, onclick: onClick }, ic, h('span', { text: label }));
  const flyLabel = h('span', { text: 'Fly-through' });
  const flyBtn = h('button', { class: 'lb-menu-tile', type: 'button', 'aria-pressed': 'false', title: 'Slowly circle the current view (T)', onclick: () => camera.toggleFlythrough() },
    icon('orbit'), flyLabel);
  const dimLabel = h('span', { text: '2D' });
  const dimIcon = h('span', { class: 'lb-menu-ic' });
  const dimBtn = h('button', { class: 'lb-menu-tile', type: 'button', onclick: () => camera.toggle2d() }, dimIcon, dimLabel);
  const northBtn = tile(camera.makeNeedle(), 'North', () => camera.resetNorth(), 'Turn the map back to north');
  const helpItem = (ic: string, label: string, onClick: () => void, extra = '') =>
    h('button', { class: `lb-menu-item ${extra}`, type: 'button', onclick: () => { closeMenu(); onClick(); } }, icon(ic), h('span', { text: label }));

  const menu = h('div', { class: 'lb-menu lb-glass', id: 'lb-menu', role: 'dialog', 'aria-label': 'More', hidden: true },
    h('div', { class: 'lb-menu-tiles' }, flyBtn, dimBtn, northBtn),
    h('div', { class: 'lb-menu-help' },
      opts.onNearby ? helpItem('locate', 'What’s near me', opts.onNearby, 'lb-menu-item--near') : null,
      opts.onTours ? helpItem('tour', 'Tours & viewpoints', opts.onTours, 'lb-menu-item--tours') : null,
      opts.onAmbient ? helpItem('play', 'Ambient mode', opts.onAmbient, 'lb-menu-item--ambient') : null,
      helpItem('help', 'How it works', opts.onTutorial),
      helpItem('info', 'Data & credits', opts.onCredits),
      helpItem('keyboard', 'Keyboard shortcuts', opts.onShortcuts, 'lb-menu-item--keys')),
    h('div', { class: 'lb-menu-title', text: 'Fly to' }),
    camera.viewsList,
  );

  const syncCamera = () => {
    const on = camera.isFlythrough();
    flyBtn.setAttribute('aria-pressed', String(on));
    flyBtn.classList.toggle('is-on', on);
    const flat = camera.isFlat();
    dimIcon.replaceChildren(icon(flat ? 'cube' : 'square'));
    setText(dimLabel, flat ? '3D' : '2D');
    dimBtn.title = flat ? 'Tilt to a 3D view' : 'Flatten to a 2D map';
  };
  camera.onChange(syncCamera);
  syncCamera();

  /** The menu sits to the left of the rail, bottom-aligned with "More", and never leaves the screen. */
  const place = () => {
    const r = el.getBoundingClientRect();
    const b = moreBtn.getBoundingClientRect();
    const W = window.innerWidth, H = window.innerHeight;
    const width = Math.min(300, r.left - 16);
    menu.style.width = `${width}px`;
    menu.style.right = `${W - r.left + 8}px`;
    // "More" can sit below the fold (short landscape screens, a scrolled rail): clamp to the viewport so the
    // menu's top and bottom both stay on screen.
    const bottom = Math.min(Math.max(8, H - b.bottom), Math.max(8, H - 168));
    menu.style.bottom = `${bottom}px`;
    menu.style.maxHeight = `${Math.max(120, H - bottom - 8)}px`;
  };
  const openMenu = () => {
    place();
    menu.hidden = false;
    moreBtn.setAttribute('aria-expanded', 'true');
    (camera.viewsList.querySelector<HTMLElement>('button.is-current') ?? flyBtn).focus({ preventScroll: true });
  };
  function closeMenu(returnFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    moreBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus) moreBtn.focus();
  }
  moreBtn.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as Node;
    if (!menu.hidden && !menu.contains(t) && !moreBtn.contains(t)) closeMenu();
  });
  window.addEventListener('resize', () => { if (!menu.hidden) place(); });

  const update = () => {
    const f = focus.get();
    views.forEach((b) => {
      const on = b.dataset.focus === f;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('is-on', on);
    });
    el.classList.toggle('is-focused', f !== 'all');
    searchBtn.setAttribute('aria-expanded', String(opts.searchOpen()));
    searchBtn.classList.toggle('is-on', opts.searchOpen());
    layersBtn.setAttribute('aria-expanded', String(opts.layersOpen()));
    layersBtn.classList.toggle('is-on', opts.layersOpen());
  };
  focus.on(update);
  update();

  return { el, menu, update, closeMenu, menuOpen: () => !menu.hidden, views, layersBtn, moreBtn, searchBtn };
}

/** "Showing buses · 312 live · ✕": the way back out of a focus view. */
export function createFocusPill(controllers: LayerController[]) {
  const dot = h('i', { class: 'lb-pill-dot' });
  const what = h('span', { class: 'lb-pill-what' });
  const count = h('span', { class: 'lb-pill-count' });
  const close = h('button', { class: 'lb-pill-x', type: 'button', 'aria-label': 'Show everything again', title: 'Show everything (Esc)', onclick: () => focus.set('all') }, icon('close'));
  const el = h('div', { class: 'lb-pill lb-glass', role: 'status', hidden: true }, dot, what, count, close);

  const countFor = (f: FocusId): string => {
    const view = focusView(f);
    if (f === 'bikes') {
      const bikes = controllers.find((c) => c.id === 'bikes')?.meta().stats?.Bikes;
      return typeof bikes === 'number' ? `${bikes.toLocaleString('en-US')} free` : '';
    }
    const transit = controllers.find((c) => c.id === 'transit') as (LayerController & { stats?: () => { counts?: Record<string, number> } }) | undefined;
    const counts = transit?.stats?.().counts;
    if (!counts || !view.modes) return '';
    const n = view.modes.reduce((s, m) => s + (counts[m] ?? 0), 0);
    return `${n.toLocaleString('en-US')} live`;
  };

  const update = () => {
    const f = focus.get();
    el.hidden = f === 'all';
    if (f === 'all') return;
    el.style.setProperty('--view', focusView(f).color);
    setText(what, `Showing ${NOUN[f]}`);
    const c = countFor(f);
    setText(count, c);
    count.hidden = !c;
  };
  focus.on(update);
  update();
  return { el, update };
}
