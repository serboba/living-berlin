// Credits drawer and keyboard shortcuts overlay.
import { h } from './dom.ts';
import { icon } from './icons.ts';

function panel(id: string, titleText: string, cls: string, body: HTMLElement[], onClose: () => void) {
  const close = h('button', { class: 'lb-iconbtn', type: 'button', 'aria-label': `Close ${titleText.toLowerCase()}` }, icon('close'));
  close.addEventListener('click', onClose);
  const el = h('div', { class: `lb-sheet ${cls} lb-glass`, id, role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': `${id}-title`, hidden: true },
    h('header', { class: 'lb-sheet-head' }, h('h2', { id: `${id}-title`, text: titleText }), close),
    ...body);
  return { el, close };
}

function toggler(el: HTMLElement, focusEl: HTMLElement, onOpen?: () => void) {
  let returnTo: HTMLElement | null = null;
  let hideTimer = 0;
  // "Open" means shown and not on its way out (the element stays visible during the fade-out).
  const isOpen = () => !el.hidden && !hideTimer;
  return {
    get open() { return isOpen(); },
    show() {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
      if (!el.hidden) { el.classList.add('is-in'); return; }
      returnTo = document.activeElement as HTMLElement | null;
      onOpen?.();
      el.hidden = false;
      requestAnimationFrame(() => el.classList.add('is-in'));
      focusEl.focus();
    },
    hide() {
      if (!isOpen()) return;
      el.classList.remove('is-in');
      hideTimer = window.setTimeout(() => { hideTimer = 0; el.hidden = true; }, 220);
      returnTo?.focus?.();
    },
  };
}

export function createCredits(credits: () => Promise<string[]>) {
  const list = h('ul', { class: 'lb-credits-list' });
  const note = h('p', { class: 'lb-credits-note', text: 'Vehicle positions are estimated from the timetable and live delay predictions, not GPS. Not for navigation.' });
  const standing = h('p', { class: 'lb-credits-standing' },
    'Independent project. Not affiliated with or endorsed by VBB, BVG, S-Bahn Berlin, Deutsche Bahn, DWD, nextbike or the State of Berlin. Each info card says whether what it shows is observed, estimated, scheduled or simulated. Licences: ',
    h('a', { href: 'https://github.com/serboba/living-berlin/blob/main/DATA_LICENSES.md', target: '_blank', rel: 'noopener noreferrer', text: 'DATA_LICENSES.md' }), '.');
  const ext = (text: string, href: string) => h('a', { href, target: '_blank', rel: 'noopener', text });
  const byline = h('p', { class: 'lb-credits-by' },
    'Living Berlin is by ', ext('Servet Bora Bayraktar', 'https://www.linkedin.com/in/servet-bora-bayraktar/'), '. ',
    'Part of ', ext('Living World', 'https://world.pja.fyi'), '. ',
    'The code is open: ', ext('source on GitHub', 'https://github.com/serboba/living-berlin'), '. Found something wrong? ',
    ext('Report it', 'https://github.com/serboba/living-berlin/issues'), '.');
  const inner = h('div', { class: 'lb-sheet-body' }, byline, list, note, standing);
  let ctl: ReturnType<typeof toggler>;
  const p = panel('lb-credits', 'Data & credits', 'lb-credits', [inner], () => ctl.hide());
  const load = async () => {
    try {
      const items = await credits();
      list.replaceChildren(...items.map((c) => h('li', { text: c })));
    } catch {
      list.replaceChildren(h('li', { class: 'lb-muted', text: 'Credits could not be loaded. Reopen this panel to try again.' }));
    }
  };
  ctl = toggler(p.el, p.close, load);
  return { el: p.el, ...ctl, get open() { return ctl.open; }, show: ctl.show, hide: ctl.hide, toggle: () => (ctl.open ? ctl.hide() : ctl.show()) };
}

const KEYS: [string[], string][] = [
  [['1', '–', '8'], 'Fly to a camera view'],
  [['T'], 'Start or stop the fly-through'],
  [['Space'], 'Play or pause the rain radar'],
  [['L'], 'Show or hide the layer panel'],
  [['/'], 'Search stations and lines'],
  [['M'], 'Ambient mode: the camera wanders by itself (any key or tap stops it)'],
  [['H'], 'Hide or show the interface'],
  [['Esc'], 'Close details, stop following, show everything'],
  [['?'], 'Show this list'],
];

export function createShortcuts() {
  const rows = h('dl', { class: 'lb-keys' }, ...KEYS.flatMap(([keys, what]) => [
    h('dt', {}, ...keys.map((k) => (k === '–' ? h('span', { class: 'lb-keys-to', text: 'to' }) : h('kbd', { text: k })))),
    h('dd', { text: what }),
  ]));
  let ctl: ReturnType<typeof toggler>;
  const p = panel('lb-shortcuts', 'Keyboard shortcuts', 'lb-shortcuts', [h('div', { class: 'lb-sheet-body' }, rows, h('p', { class: 'lb-muted', text: 'Drag to pan, right-drag or Ctrl-drag to tilt and rotate.' }))], () => ctl.hide());
  ctl = toggler(p.el, p.close);
  return { el: p.el, get open() { return ctl.open; }, show: ctl.show, hide: ctl.hide, toggle: () => (ctl.open ? ctl.hide() : ctl.show()) };
}
