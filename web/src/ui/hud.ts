// The Living Berlin HUD: app shell around the map. Mount once after creating the map.
import '@fontsource-variable/mona-sans/standard.css';
import './hud.css';
import { h } from './dom.ts';
import { showLoader } from './loading.ts';
import { createBrand } from './brand.ts';
import { createDock } from './dock.ts';
import { createTimeline } from './timeline.ts';
import { createCamera } from './camera.ts';
import { createCard } from './card.ts';
import { createCredits, createShortcuts } from './overlays.ts';
import { createRail, createFocusPill } from './focusbar.ts';
import { createTutorial, tourDone } from './tutorial.ts';
import { createSearch } from './search.ts';
import { createTours } from './tours.ts';
import { createNearby } from './nearby.ts';
import { createAmbient } from './ambient.ts';
import { dividedView } from './divided.ts';
import { focus } from '../core/focus.ts';
import type { Selection } from '../core/types.ts';
import type { Hud, MountHudOptions } from './types.ts';

export type { Hud, MountHudOptions, ThemeMode, WeatherSource, CameraPreset } from './types.ts';
export { PRESETS } from './camera.ts';

export function mountHud(opts: MountHudOptions): Hud {
  const { map, controllers, radar, weather, theme, credits } = opts;
  const loader = showLoader();
  const followCbs: ((f: boolean) => void)[] = [];

  const root = h('div', { class: 'lb-hud', id: 'lb-hud' });
  root.dataset.focus = focus.get();
  focus.on((f) => { root.dataset.focus = f; });
  document.documentElement.classList.add('lb-root');

  const brand = createBrand(weather);
  const radarCtl = controllers.find((c) => c.id === 'radar');
  const timeline = radar ? createTimeline(radar) : null;

  const card = createCard({
    onClose: () => hud.showSelection(null),
    onFollow: (on) => {
      if (!on) camera.stopFollow();
      else if (card.selection) camera.startFollow(() => card.selection?.position() ?? null, () => card.selection?.followTarget?.() ?? null);
    },
  });
  const camera = createCamera(map, {
    // When the card covers the middle of the screen (phone bottom sheet / narrow side panel),
    // follow the object in the middle of the map area that is still visible.
    focusOffset: () => {
      if (!card.selection || card.el.hidden) return [0, 0];
      const r = card.el.getBoundingClientRect();
      const W = window.innerWidth, H = window.innerHeight;
      if (r.top > H / 2 + 24 || r.left > W / 2 + 24) return [0, 0];
      if (r.width > W * 0.8) {
        const top = brand.el.isConnected ? brand.el.getBoundingClientRect().bottom : 0;
        return [0, (top + r.top) / 2 - H / 2];
      }
      return [r.left / 2 - W / 2, 0];
    },
    // Follow frames the vehicle in the map area no panel covers: the card (right side, or the bottom sheet) and the
    // open Layers panel down the left
    freeInset: () => {
      const W = window.innerWidth, H = window.innerHeight, ins = { left: 0, right: 0, top: 0, bottom: 0 };
      if (card.selection && !card.el.hidden) {
        const r = card.el.getBoundingClientRect();
        if (r.width > W * 0.8) ins.bottom = Math.max(0, H - r.top + 12);
        else if (r.left > W / 2) ins.right = Math.max(0, W - r.left + 12);
        else ins.left = Math.max(0, r.right + 12);
      }
      const tl = root.querySelector('.lb-zone--tl')?.getBoundingClientRect();
      if (tl && tl.height > H * 0.45 && tl.right < W * 0.45) ins.left = Math.max(ins.left, tl.right + 12);
      return ins;
    },
    onPick: () => rail?.closeMenu(),
    onFollowChange: (f) => {
      card.setFollowing(f);
      followCbs.forEach((cb) => cb(f));
    },
  });
  const creditsPanel = createCredits(credits);
  const shortcuts = createShortcuts();
  const showCredits = () => { shortcuts.hide(); creditsPanel.toggle(); };
  const showShortcuts = () => { creditsPanel.hide(); shortcuts.toggle(); };

  // The rain radar timeline only takes screen space while there is rain to watch (observed or forecast).
  const WET = new Set(['rain', 'sleet', 'snow', 'hail', 'thunderstorm']);
  const raining = () => {
    const s = radarCtl?.meta().stats ?? {};
    const mm = (v: unknown) => parseFloat(String(v ?? '0')) || 0;
    return mm(s.Peak) > 0 || mm(s.Coverage) > 0 || WET.has(weather?.get()?.condition ?? '');
  };
  const refresh = () => {
    const now = Date.now();
    dock.update(now);
    pill.update();
    rail?.update();
    timeline?.setShown(!!radarCtl?.visible && radar!.frames().length > 0 && raining());
  };
  let rail: ReturnType<typeof createRail> | null = null;
  const dock = createDock(controllers, {
    onToggle: refresh,
    onCredits: showCredits,
    onShortcuts: showShortcuts,
    onOpenChange: () => rail?.update(),
  });
  const pill = createFocusPill(controllers);
  const search = createSearch({
    map, controllers,
    showSelection: (sel) => hud.showSelection(sel), // late-bound: main.ts wraps hud.showSelection
    onOpenChange: () => rail?.update(),
    closeOthers: () => { nearby.close(); rail?.closeMenu(); creditsPanel.hide(); shortcuts.hide(); if (!dock.scrim.hidden) dock.setOpen(false); },
  });
  // "Near me" card (ui/nearby.ts), opened from the More menu
  const nearby = createNearby({
    map, controllers, weather,
    showSelection: (sel) => hud.showSelection(sel),
    onOpenChange: () => rail?.update(),
    closeOthers: () => { search.close(); tours.close(); rail?.closeMenu(); creditsPanel.hide(); shortcuts.hide(); if (!dock.scrim.hidden) dock.setOpen(false); },
  });
  rail = createRail(camera, {
    onSearch: () => search.toggle(),
    searchOpen: () => search.isOpen(),
    onLayers: () => dock.toggle(),
    layersOpen: () => dock.isOpen(),
    onTutorial: () => tutorial.start(),
    onCredits: showCredits,
    onShortcuts: showShortcuts,
    onTours: () => tours.toggle(),
    onNearby: () => nearby.toggle(),
    onAmbient: () => ambient.toggle(),
  });
  const railEl = rail.el;
  // Picking a view in a focus mode closes the phone sheet so the result is visible.
  focus.on(() => { if (dock.scrim.hidden === false) dock.setOpen(false); });

  const closePanels = () => {
    search.close();
    nearby.close();
    rail?.closeMenu();
    creditsPanel.hide();
    shortcuts.hide();
    if (!dock.scrim.hidden) dock.setOpen(false);
  };
  /** Tutorial: show the airborne plane nearest to the view (if the aircraft layer has one). */
  const flyToPlane = () => {
    const list = ((globalThis as any).__aircraft?.planes?.() ?? []) as { x: number; y: number; z: number; ground: boolean }[];
    const c = map.getCenter();
    const air = list.filter((p) => !p.ground && p.z > 200).sort((a, b) => Math.hypot(a.x - c.lng, a.y - c.lat) - Math.hypot(b.x - c.lng, b.y - c.lat));
    const p = air[0];
    if (p) map.flyTo({ center: [p.x, p.y], zoom: Math.max(11.5, 14 - p.z / 2500), pitch: 55, duration: 2400, essential: true });
  };
  dividedView.attach(map, controllers); // "Divided Berlin" view (ui/divided.ts), switched from the Wall card / Layers sheet
  const tours = createTours({ map, camera, controllers, closeOthers: () => { closePanels(); hud.showSelection(null); } });
  // Ambient mode (ui/ambient.ts): M or the More menu; any input ends it
  const ambient = createAmbient({ map, camera, controllers, onStart: () => { closePanels(); tours.close(); hud.showSelection(null); document.documentElement.classList.remove('lb-bare'); } });
  const tutorial = createTutorial([
    { title: 'Welcome to Living Berlin', text: 'A live 3D map of the city. Every moving light is a real train, tram or bus, placed from the timetable and live delays.', before: closePanels },
    { title: 'Tap anything that moves', text: 'Tap a vehicle to see its line, where it is heading and how late it is. Press Follow to ride along.', target: () => 'map', before: () => { closePanels(); hud.showSelection(null); } },
    { title: 'Planes overhead', text: 'Aircraft fly at their real altitude, live from the ADS-B receiver network. Tap one for its flight, height and speed.', target: () => 'map', before: () => { closePanels(); hud.showSelection(null); flyToPlane(); } },
    { title: 'One tap, one kind of transport', text: 'Tap Bus to see only buses, or pick Tram, U-Bahn, S-Bahn or Bikes. Tap it again, or the ✕ at the top, to see everything.', target: () => railEl.querySelector('.lb-rail-group'), before: closePanels },
    { title: 'All the layers', text: 'Planes, rivers, air quality, the rain radar, markets and more. Switch them on and off here.', target: () => rail!.layersBtn, before: closePanels },
    { title: 'Berlin right now', text: 'Local time and the current weather. The city is lit by the real sun, and rain, snow and fog show up when they happen; the live radar plays over the map.', target: () => brand.el, before: closePanels },
    { title: 'Views and help', text: 'Fly to landmarks, start a slow fly-through, switch between 2D and 3D, or replay this tour.', target: () => rail!.moreBtn, before: closePanels },
  ]);

  root.append(
    h('div', { class: 'lb-zone lb-zone--tl' }, brand.el, dock.el),
    h('div', { class: 'lb-zone lb-zone--top' }, pill.el),
    h('div', { class: 'lb-zone lb-zone--right' }, card.el),
    h('div', { class: 'lb-zone lb-zone--bottom' }, timeline?.el ?? null),
    h('div', { class: 'lb-zone lb-zone--rail' }, rail.el),
    dock.scrim,
    rail.menu,
    creditsPanel.el,
    shortcuts.el,
    search.el,
    nearby.el,
    tours.el,
  );
  document.body.append(root, tutorial.el);
  // Keep the loading screen on top until hideLoading().
  if (loader.el.isConnected) document.body.append(loader.el);

  // OSM's guidelines allow tucking the attribution behind the (i) button on small screens only.
  if (window.matchMedia('(max-width: 699px), (max-height: 500px)').matches) {
    map.once('load', () => {
      const a = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
      a?.classList.remove('maplibregl-compact-show');
      a?.removeAttribute('open');
    });
  }

  // ---------- theme ----------
  let mode = '';
  const applyTheme = () => {
    const m = theme?.().mode ?? 'night';
    if (m !== mode) { mode = m; root.dataset.mode = m; document.documentElement.dataset.lbMode = m; }
  };

  // ---------- 1 Hz ticker ----------
  const tick = () => {
    brand.tick(new Date());
    refresh();
    applyTheme();
    const sel = card.selection;
    if (sel) {
      card.refresh();
      if (!sel.position()) { card.markGone(); camera.stopFollow(); }
    }
  };
  tick();
  // Align ticks to the wall-clock second so the clock never skips.
  const schedule = () => setTimeout(() => { tick(); schedule(); }, 1000 - (Date.now() % 1000) + 5);
  schedule();

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const k = e.key;
    if (k === 'Escape') {
      if (search.isOpen()) search.close();
      else if (nearby.isOpen()) nearby.close();
      else if (shortcuts.open) shortcuts.hide();
      else if (creditsPanel.open) creditsPanel.hide();
      else if (rail?.menuOpen()) rail.closeMenu(true);
      else if (!dock.scrim.hidden) dock.setOpen(false);
      else if (camera.isFollowing()) camera.stopFollow();
      else if (card.selection) hud.showSelection(null);
      else if (focus.get() !== 'all') focus.set('all');
      else return;
      e.preventDefault();
      return;
    }
    if (k === '/') { search.open(); e.preventDefault(); return; }
    if (/^[1-8]$/.test(k)) { camera.goKey(k); e.preventDefault(); return; }
    if (k === 't' || k === 'T') { camera.toggleFlythrough(); return; }
    if (k === 'l' || k === 'L') { dock.toggle(); return; }
    if (k === 'm' || k === 'M') { ambient.toggle(); e.preventDefault(); return; }
    if (k === 'h' || k === 'H') { document.documentElement.classList.toggle('lb-bare'); return; }
    if (k === '?') { creditsPanel.hide(); shortcuts.toggle(); e.preventDefault(); return; }
    if (k === ' ' && timeline && !(t instanceof HTMLButtonElement) && t?.getAttribute('role') !== 'switch') {
      timeline.togglePlay();
      e.preventDefault();
    }
  });

  const hud: Hud = {
    showSelection(sel: Selection | null) {
      const prev = card.selection;
      if (!sel || (prev && prev.key !== sel.key)) camera.stopFollow();
      card.show(sel);
      if (!sel && prev) { search.selectionCleared(); nearby.selectionCleared(); }
      // Keep the tapped thing in sight: if the card (phone bottom sheet / side panel) now covers it, glide the map so it
      // sits in the middle of the area that is still visible.
      if (sel && (!prev || prev.key !== sel.key)) requestAnimationFrame(() => {
        const pos = card.selection === sel ? sel.position() : null;
        if (!pos || card.el.hidden) return;
        const [ox, oy] = camera.focusOffset();
        if (!ox && !oy) return;
        const r = card.el.getBoundingClientRect(), c = map.getCanvas().getBoundingClientRect();
        const p = map.project(pos);
        const x = p.x + c.left, y = p.y + c.top;
        const covered = x > r.left - 16 && x < r.right + 16 && y > r.top - 16 && y < r.bottom + 16;
        const offscreen = x < c.left + 24 || x > c.right - 24 || y < c.top + 24 || y > c.bottom - 24;
        if (covered || offscreen) map.easeTo({ center: pos, offset: [ox, oy], duration: 650 });
      });
    },
    onFollowChange(cb) { followCbs.push(cb); },
    deckLayers: (nowMs) => [...search.deckLayers(nowMs), ...tours.deckLayers(nowMs), ...nearby.deckLayers(nowMs)],
    setLoading(progress, label) { loader.set(progress, label); },
    hideLoading() {
      const wasShown = loader.el.isConnected && !loader.el.classList.contains('is-leaving');
      loader.hide();
      // First visit: the tutorial starts once the loading screen has faded (?tour forces it).
      const force = new URLSearchParams(location.search).has('tour');
      if (wasShown && (force || !tourDone())) setTimeout(() => tutorial.start(), 1100);
    },
  };
  return hud;
}
