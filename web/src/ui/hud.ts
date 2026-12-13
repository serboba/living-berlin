// The Living Berlin HUD: app shell around the map. Mount once after creating the map.
import '@fontsource-variable/mona-sans/standard.css';
import './hud.css';
import { h } from './dom.ts';
import { showLoader } from './loading.ts';
import { createBrand } from './brand.ts';
import { createStats } from './stats.ts';
import { createDock } from './dock.ts';
import { createTimeline } from './timeline.ts';
import { createCamera } from './camera.ts';
import { createCard } from './card.ts';
import { createCredits, createShortcuts } from './overlays.ts';
import type { Selection } from '../core/types.ts';
import type { Hud, MountHudOptions } from './types.ts';

export type { Hud, MountHudOptions, ThemeMode, WeatherSource, CameraPreset } from './types.ts';
export { PRESETS } from './camera.ts';

export function mountHud(opts: MountHudOptions): Hud {
  const { map, controllers, radar, weather, theme, credits } = opts;
  const loader = showLoader();
  const followCbs: ((f: boolean) => void)[] = [];

  const root = h('div', { class: 'lb-hud', id: 'lb-hud' });
  document.documentElement.classList.add('lb-root');

  const brand = createBrand(weather);
  const stats = createStats(controllers);
  const radarCtl = controllers.find((c) => c.id === 'radar');
  const timeline = radar ? createTimeline(radar) : null;

  const card = createCard({
    onClose: () => hud.showSelection(null),
    onFollow: (on) => {
      if (!on) camera.stopFollow();
      else if (card.selection) camera.startFollow(() => card.selection?.position() ?? null);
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
        const top = stats.el.isConnected && !stats.el.hidden ? stats.el.getBoundingClientRect().bottom : 0;
        return [0, (top + r.top) / 2 - H / 2];
      }
      return [r.left / 2 - W / 2, 0];
    },
    onFollowChange: (f) => {
      card.setFollowing(f);
      followCbs.forEach((cb) => cb(f));
    },
  });
  const creditsPanel = createCredits(credits);
  const shortcuts = createShortcuts();

  const refresh = () => {
    const now = Date.now();
    dock.update(now);
    stats.update();
    timeline?.setShown(!!radarCtl?.visible && radar!.frames().length > 0);
  };
  const dock = createDock(controllers, {
    onToggle: refresh,
    onCredits: () => { shortcuts.hide(); creditsPanel.toggle(); },
    onShortcuts: () => { creditsPanel.hide(); shortcuts.toggle(); },
  });

  root.append(
    h('div', { class: 'lb-zone lb-zone--tl' }, brand.el, dock.el),
    h('div', { class: 'lb-zone lb-zone--top' }, stats.el),
    h('div', { class: 'lb-zone lb-zone--right' }, card.el),
    h('div', { class: 'lb-zone lb-zone--bottom' }, timeline?.el ?? null),
    h('div', { class: 'lb-zone lb-zone--br' }, camera.el),
    creditsPanel.el,
    shortcuts.el,
  );
  document.body.append(root);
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
      if (shortcuts.open) shortcuts.hide();
      else if (creditsPanel.open) creditsPanel.hide();
      else if (camera.viewsOpen()) camera.closeViews(true);
      else if (camera.isFollowing()) camera.stopFollow();
      else if (card.selection) hud.showSelection(null);
      else return;
      e.preventDefault();
      return;
    }
    if (/^[1-8]$/.test(k)) { camera.goKey(k); e.preventDefault(); return; }
    if (k === 't' || k === 'T') { camera.toggleTour(); return; }
    if (k === 'l' || k === 'L') { dock.toggle(); return; }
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
    },
    onFollowChange(cb) { followCbs.push(cb); },
    setLoading(progress, label) { loader.set(progress, label); },
    hideLoading() { loader.hide(); },
  };
  return hud;
}
