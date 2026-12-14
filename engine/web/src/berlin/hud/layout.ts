// The classic layout behaviour (web/src/ui/hud.ts, dock.ts): several panels open at once, each hidden or collapsed on
// its own, remembered across visits.
//  - Desktop: a left column with the brand card over the Layers dock; the dock collapses to its header (L, or a tap on
//    the header). The vehicle card and the drawers stay on the right, so the dock and a card are open together.
//  - Phone portrait: the dock is a bottom sheet with a handle: collapsed (just the handle bar), half and full. Tap the
//    handle to step it, drag it to snap, ✕ or L to put it away.
//  - The rain radar timeline can be shown or hidden.
import { h } from '../../ui/dom.ts';

export type DockState = 'open' | 'min';
export type SheetState = 'closed' | 'min' | 'half' | 'full';
const K = { dock: 'lb.hud.dock', sheet: 'lb.hud.sheet', timeline: 'lb.hud.timeline' };
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

const sheetMq = matchMedia('(max-width: 760px) and (orientation: portrait)');
export const isSheet = () => sheetMq.matches;

export interface LayoutParts {
  brand: HTMLElement;
  dock: { el: HTMLElement; handle: HTMLElement; closeBtn: HTMLElement; inner: HTMLElement; repaint: () => void };
  /** the top bar's Layers button, kept lit while the dock is open */
  button: () => HTMLElement | null;
}

export function createLayout(p: LayoutParts) {
  const panel = h('section', { class: 'lbh-dockp lbh-glass' }, p.dock.el);
  const col = h('div', { class: 'lbh-col' }, p.brand, panel);
  let dock: DockState = get(K.dock) === 'min' ? 'min' : 'open';
  let sheet: SheetState = (['closed', 'min', 'half', 'full'] as const).find((s) => s === get(K.sheet)) ?? 'closed';

  function paint() {
    const sh = isSheet(), open = sh ? sheet !== 'closed' && sheet !== 'min' : dock === 'open';
    panel.dataset.state = sh ? sheet : dock;
    panel.hidden = sh && sheet === 'closed';
    document.body.classList.toggle('lbh-dock-open', open && !sh);
    document.body.classList.toggle('lbh-sheet-up', sh && open);
    p.dock.handle.setAttribute('aria-expanded', String(open));
    p.dock.inner.toggleAttribute('inert', !open);
    syncButton();
    panel.style.removeProperty('--drag');
    if (open) p.dock.repaint();
  }
  /** the App clears every lit top-bar button when a drawer closes: light Layers again while the dock is open */
  function syncButton() { p.button()?.classList.toggle('on', isSheet() ? sheet !== 'closed' : dock === 'open'); }
  const setDock = (s: DockState) => { dock = s; put(K.dock, s); paint(); };
  const setSheet = (s: SheetState) => { sheet = s; put(K.sheet, s); paint(); };

  /** L and the top bar's Layers button: collapse or bring back the dock (phone: put the sheet away or raise it to half). */
  function toggle() { if (isSheet()) setSheet(sheet === 'closed' || sheet === 'min' ? 'half' : 'closed'); else setDock(dock === 'open' ? 'min' : 'open'); }
  function open() { if (isSheet()) { if (sheet !== 'full') setSheet('half'); } else setDock('open'); }

  p.dock.handle.addEventListener('click', () => {
    if (drag?.moved) return;
    if (isSheet()) setSheet(sheet === 'min' ? 'half' : sheet === 'half' ? 'full' : 'min'); else setDock(dock === 'open' ? 'min' : 'open');
  });
  p.dock.closeBtn.addEventListener('click', () => { if (isSheet()) setSheet('closed'); else setDock('min'); });

  // ---- phone: drag the handle; on release snap to the nearest of collapsed / half / full (a quick flick goes one step)
  let drag: { y0: number; h0: number; t0: number; moved: boolean } | null = null;
  const heights = () => { const vh = innerHeight; return { min: 58, half: Math.round(vh * 0.5), full: Math.round(vh - 120) }; };
  p.dock.handle.addEventListener('pointerdown', (e) => {
    if (!isSheet()) return;
    drag = { y0: e.clientY, h0: panel.getBoundingClientRect().height, t0: performance.now(), moved: false };
    p.dock.handle.setPointerCapture(e.pointerId);
  });
  p.dock.handle.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.y0; if (Math.abs(dy) > 6) drag.moved = true; if (!drag.moved) return;
    const H = heights(), hgt = Math.max(H.min, Math.min(H.full, drag.h0 - dy));
    panel.style.setProperty('--drag', `${hgt}px`); panel.classList.add('is-dragging');
  });
  const end = (e: PointerEvent) => {
    const d = drag; if (!d) return; panel.classList.remove('is-dragging');
    if (!d.moved) { drag = null; return; }
    const H = heights(), hgt = panel.getBoundingClientRect().height, v = (d.y0 - e.clientY) / Math.max(1, performance.now() - d.t0);
    const order: SheetState[] = ['min', 'half', 'full'];
    let s: SheetState = (Object.entries(H) as [SheetState, number][]).reduce((a, b) => (Math.abs(b[1] - hgt) < Math.abs(a[1] - hgt) ? b : a))[0];
    if (Math.abs(v) > 0.6) { const i = order.indexOf(sheet === 'closed' ? 'min' : sheet); s = order[Math.max(0, Math.min(2, i + (v > 0 ? 1 : -1)))]; }
    setSheet(s);
    setTimeout(() => { drag = null; }, 0); // swallow the click that follows the drag
  };
  p.dock.handle.addEventListener('pointerup', end);
  p.dock.handle.addEventListener('pointercancel', end);
  sheetMq.addEventListener('change', paint);

  // ---- the rain radar timeline: shown unless put away
  let timeline = get(K.timeline) !== 'off';
  const paintTimeline = () => document.documentElement.classList.toggle('lbh-tl-off', !timeline);
  const setTimeline = (v: boolean) => { timeline = v; put(K.timeline, v ? 'on' : 'off'); paintTimeline(); };
  paintTimeline();

  paint();
  return {
    col, panel, toggle, open, paint, syncButton,
    /** the phone sheet steps down to its handle when something else needs the bottom of the screen (a vehicle card) */
    lower: () => { if (isSheet() && (sheet === 'half' || sheet === 'full')) { sheet = 'min'; paint(); } },
    isOpen: () => (isSheet() ? sheet === 'half' || sheet === 'full' : dock === 'open'),
    timeline: { get: () => timeline, set: setTimeline },
  };
}
