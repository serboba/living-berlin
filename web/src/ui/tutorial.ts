// First-visit tutorial: a few short steps with a spotlight on the relevant control. Next / Back / Skip, step dots,
// Enter / arrows / Esc on keyboards. Steps whose control is missing or hidden are shown centred instead, so the
// tour never gets stuck. Done (finished or skipped) is remembered in localStorage.
import { h, setText } from './dom.ts';
import { icon } from './icons.ts';

export const TOUR_DONE_KEY = 'lb-tour-done';

export interface TutorialStep {
  title: string;
  text: string;
  /** The element to highlight; null/missing/hidden → a centred card. 'map' highlights the middle of the map. */
  target?: () => Element | null | 'map';
  /** Called before the step is shown (e.g. close a panel that would cover the target). */
  before?: () => void;
}

const MARGIN = 12;
const GAP = 14;

export function tourDone(): boolean {
  try { return localStorage.getItem(TOUR_DONE_KEY) === '1'; } catch { return true; }
}

export function createTutorial(steps: TutorialStep[], opts: { onClose?: () => void } = {}) {
  const spot = h('div', { class: 'lb-tour-spot' });
  const title = h('h2', { class: 'lb-tour-title', id: 'lb-tour-title' });
  const text = h('p', { class: 'lb-tour-text', id: 'lb-tour-text' });
  const count = h('span', { class: 'lb-tour-count' });
  const dots = h('div', { class: 'lb-tour-dots', 'aria-hidden': 'true' }, ...steps.map(() => h('i')));
  const back = h('button', { class: 'lb-tour-btn lb-tour-btn--ghost', type: 'button', text: 'Back' });
  const next = h('button', { class: 'lb-tour-btn lb-tour-btn--primary', type: 'button' });
  const skip = h('button', { class: 'lb-tour-skip', type: 'button', text: 'Skip' });
  const arrow = h('i', { class: 'lb-tour-arrow' });
  const card = h('div', { class: 'lb-tour-card lb-glass', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'lb-tour-title', 'aria-describedby': 'lb-tour-text' },
    arrow,
    h('div', { class: 'lb-tour-top' }, count, skip),
    title, text,
    h('div', { class: 'lb-tour-foot' }, dots, h('div', { class: 'lb-tour-nav' }, back, next)),
  );
  const el = h('div', { class: 'lb-tour', hidden: true }, spot, card);

  let i = 0;
  let open = false;
  let returnTo: HTMLElement | null = null;

  const targetRect = (): DOMRect | null => {
    const t = steps[i].target?.();
    if (t === 'map') {
      const W = window.innerWidth, H = window.innerHeight;
      const s = Math.min(150, W * 0.36);
      return new DOMRect(W / 2 - s / 2, H * 0.48 - s / 2, s, s);
    }
    if (!t || !(t as HTMLElement).isConnected) return null;
    const r = t.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return null;
    return r;
  };

  const layout = () => {
    if (!open) return;
    const W = window.innerWidth, H = window.innerHeight;
    const r = targetRect();
    const isMap = steps[i].target?.() === 'map';
    el.classList.toggle('is-centred', !r);
    spot.classList.toggle('is-round', isMap);
    card.style.width = `${Math.min(340, W - 2 * MARGIN)}px`;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    if (!r) {
      spot.style.cssText = `left:${W / 2}px;top:${H / 2}px;width:0;height:0`;
      card.style.left = `${(W - cw) / 2}px`;
      card.style.top = `${Math.max(MARGIN, (H - ch) / 2)}px`;
      arrow.hidden = true;
      return;
    }
    const pad = 6;
    spot.style.cssText = `left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + 2 * pad}px;height:${r.height + 2 * pad}px`;
    // Pick the side with the most room that fits the card: left/right of tall narrow targets (the rail), else below/above.
    const room = { left: r.left - GAP - MARGIN, right: W - r.right - GAP - MARGIN, below: H - r.bottom - GAP - MARGIN, above: r.top - GAP - MARGIN };
    let side: 'left' | 'right' | 'below' | 'above';
    if (room.below >= ch) side = 'below';
    else if (room.above >= ch) side = 'above';
    else if (room.left >= Math.min(cw, 240)) side = 'left';
    else if (room.right >= Math.min(cw, 240)) side = 'right';
    else side = room.below > room.above ? 'below' : 'above';
    if (r.height > r.width * 1.6 && room.left >= Math.min(cw, 240)) side = 'left';
    let x: number, y: number;
    if (side === 'left' || side === 'right') {
      const w = Math.min(cw, side === 'left' ? room.left : room.right);
      card.style.width = `${w}px`;
      const hh = card.offsetHeight;
      x = side === 'left' ? r.left - GAP - w : r.right + GAP;
      y = Math.min(Math.max(MARGIN, r.top + r.height / 2 - hh / 2), H - hh - MARGIN);
    } else {
      x = Math.min(Math.max(MARGIN, r.left + r.width / 2 - cw / 2), W - cw - MARGIN);
      y = side === 'below' ? r.bottom + GAP : r.top - GAP - ch;
      y = Math.min(Math.max(MARGIN, y), H - ch - MARGIN);
    }
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
    // Arrow points at the target's centre, clamped to the card edge.
    arrow.hidden = false;
    arrow.dataset.side = side;
    const cr = { w: card.offsetWidth, h: card.offsetHeight };
    if (side === 'left' || side === 'right') arrow.style.cssText = `top:${Math.min(Math.max(16, r.top + r.height / 2 - y), cr.h - 16)}px`;
    else arrow.style.cssText = `left:${Math.min(Math.max(18, r.left + r.width / 2 - x), cr.w - 18)}px`;
  };

  const render = () => {
    const s = steps[i];
    s.before?.();
    setText(title, s.title);
    setText(text, s.text);
    setText(count, `${i + 1} of ${steps.length}`);
    [...dots.children].forEach((d, k) => d.classList.toggle('is-on', k === i));
    back.hidden = i === 0;
    next.replaceChildren(i === steps.length - 1 ? 'Start exploring' : 'Next', i === steps.length - 1 ? '' : icon('chevron', 'lb-ic lb-tour-next-ic'));
    card.classList.remove('is-swap');
    void card.offsetWidth;
    card.classList.add('is-swap');
    layout();
    // Layout again once panels closed by `before` have settled.
    setTimeout(layout, 320);
  };

  const finish = () => {
    if (!open) return;
    open = false;
    try { localStorage.setItem(TOUR_DONE_KEY, '1'); } catch { /* private mode */ }
    el.classList.remove('is-in');
    setTimeout(() => { if (!open) el.hidden = true; }, 250);
    returnTo?.focus?.();
    opts.onClose?.();
  };
  const go = (d: number) => {
    const n = i + d;
    if (n < 0) return;
    if (n >= steps.length) { finish(); return; }
    i = n;
    render();
  };
  next.addEventListener('click', () => go(1));
  back.addEventListener('click', () => go(-1));
  skip.addEventListener('click', finish);

  // Capture phase + preventDefault: the HUD's own shortcuts (Esc closes the card, digits fly the camera) stay quiet.
  window.addEventListener('keydown', (e) => {
    if (!open) return;
    const k = e.key;
    if (k === 'Escape') finish();
    else if (k === 'Enter' || k === 'ArrowRight') { if (k === 'Enter' && document.activeElement === back) go(-1); else go(1); }
    else if (k === 'ArrowLeft') go(-1);
    else if (k === 'Tab') {
      const f = [...card.querySelectorAll<HTMLElement>('button:not([hidden])')];
      const at = f.indexOf(document.activeElement as HTMLElement);
      (f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length])?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  window.addEventListener('resize', () => requestAnimationFrame(layout));

  return {
    el,
    get open() { return open; },
    start(at = 0) {
      if (open) return;
      open = true;
      i = Math.max(0, Math.min(steps.length - 1, at));
      returnTo = document.activeElement as HTMLElement | null;
      el.hidden = false;
      render();
      requestAnimationFrame(() => el.classList.add('is-in'));
      // Keyboard users land on Next; on touch screens a focus ring on it would only look like a stuck button.
      if (window.matchMedia('(pointer: fine)').matches) next.focus({ preventScroll: true });
    },
    finish,
  };
}
