// Layer dock: one row per LayerController with switch, live status, summary and legend.
import { h, setText, ago } from './dom.ts';
import { icon } from './icons.ts';
import { LAYER_HUE } from './stats.ts';
import type { LayerController, LayerMeta } from '../core/types.ts';

type Status = 'live' | 'stale' | 'error' | 'waiting';
const STATUS_TEXT: Record<Status, string> = { live: 'Live', stale: 'Stale', error: 'Offline', waiting: 'Waiting' };

function status(m: LayerMeta): Status {
  if (m.error && m.updated == null) return 'error';
  if (m.updated == null) return 'waiting';
  if (m.stale || m.error) return 'stale';
  return 'live';
}

function layerRow(c: LayerController, onToggle: () => void) {
  const id = `lb-layer-${c.id}`;
  const sw = h('button', { class: 'lb-switch', role: 'switch', type: 'button', 'aria-checked': String(c.visible), 'aria-labelledby': `${id}-name` }, h('i'));
  const pill = h('span', { class: 'lb-status' }, h('i', { class: 'lb-dot' }), h('span', { class: 'lb-status-text' }));
  const updated = h('span', { class: 'lb-updated' });
  const summary = h('p', { class: 'lb-summary' });
  const legendList = h('ul', { class: 'lb-legend', id: `${id}-legend` });
  const legendWrap = h('div', { class: 'lb-legend-wrap' }, legendList);
  const legendBtn = h('button', { class: 'lb-legend-btn', type: 'button', 'aria-expanded': String(c.id === 'transit'), 'aria-controls': `${id}-legend` },
    h('span', { text: 'Legend' }), icon('chevron', 'lb-ic lb-ic--chev'));
  const row = h('article', { class: 'lb-layer', id, style: `--hue:${LAYER_HUE[c.id] ?? '#fff'}` },
    h('div', { class: 'lb-layer-head' },
      sw,
      h('h3', { id: `${id}-name`, class: 'lb-layer-name', text: c.label }),
      pill,
    ),
    h('div', { class: 'lb-layer-body' }, summary, h('div', { class: 'lb-layer-foot' }, updated, legendBtn)),
    legendWrap,
  );
  row.classList.toggle('legend-open', c.id === 'transit');

  sw.addEventListener('click', () => { c.setVisible(!c.visible); onToggle(); });
  legendBtn.addEventListener('click', () => {
    const open = !row.classList.contains('legend-open');
    row.classList.toggle('legend-open', open);
    legendBtn.setAttribute('aria-expanded', String(open));
  });

  let legendKey = '';
  const update = (now: number) => {
    const m = c.meta();
    const s = status(m);
    row.dataset.status = s;
    row.classList.toggle('is-off', !c.visible);
    sw.setAttribute('aria-checked', String(c.visible));
    setText(pill.lastChild as Element, STATUS_TEXT[s]);
    pill.title = m.error ? String(m.error) : '';
    setText(updated, s === 'error' ? 'Feed unreachable, retrying' : ago(m.updated, now));
    setText(summary, m.summary || '');
    const legend = m.legend ?? [];
    const key = JSON.stringify(legend);
    if (key !== legendKey) {
      legendKey = key;
      legendList.replaceChildren(...legend.map((l) => {
        const sw = h('i', { class: 'lb-swatch' });
        sw.style.background = l.color;
        return h('li', {}, sw, h('span', { class: 'lb-legend-label', text: l.label }), l.count == null ? null : h('span', { class: 'lb-legend-count', text: l.count.toLocaleString('en-US') }));
      }));
      legendBtn.hidden = legend.length === 0;
    }
  };
  return { row, update };
}

export function createDock(controllers: LayerController[], opts: { onToggle: () => void; onCredits: () => void; onShortcuts: () => void }) {
  const rows = controllers.map((c) => layerRow(c, opts.onToggle));
  const handle = h('button', { class: 'lb-dock-handle', type: 'button', 'aria-expanded': 'true', 'aria-controls': 'lb-dock-rows', title: 'Show or hide layers (L)' },
    icon('layers'), h('span', { class: 'lb-dock-title', text: 'Layers' }), h('span', { class: 'lb-dock-count' }), icon('chevron', 'lb-ic lb-ic--chev'));
  const count = handle.querySelector<HTMLElement>('.lb-dock-count')!;
  const body = h('div', { class: 'lb-dock-rows', id: 'lb-dock-rows' }, ...rows.map((r) => r.row));
  const foot = h('div', { class: 'lb-dock-foot' },
    h('button', { class: 'lb-textbtn', type: 'button', onclick: opts.onCredits }, icon('info'), 'Data & credits'),
    h('button', { class: 'lb-textbtn lb-textbtn--quiet', type: 'button', onclick: opts.onShortcuts, 'aria-label': 'Keyboard shortcuts', title: 'Keyboard shortcuts (?)' }, icon('keyboard'), h('kbd', { text: '?' })),
  );
  const el = h('nav', { class: 'lb-dock lb-glass', 'aria-label': 'Map layers' }, handle, h('div', { class: 'lb-dock-inner' }, body, foot));

  const setOpen = (open: boolean) => {
    el.classList.toggle('is-collapsed', !open);
    handle.setAttribute('aria-expanded', String(open));
  };
  handle.addEventListener('click', () => setOpen(el.classList.contains('is-collapsed')));
  if (window.matchMedia('(max-width: 699px)').matches) setOpen(false);

  const update = (now = Date.now()) => {
    rows.forEach((r) => r.update(now));
    setText(count, `${controllers.filter((c) => c.visible).length}/${controllers.length}`);
  };
  update();
  return { el, update, toggle: () => setOpen(el.classList.contains('is-collapsed')), setOpen };
}
