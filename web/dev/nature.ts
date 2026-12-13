// Dev page for the nature/sky plug-in layers: http://localhost:<port>/dev/nature.html
// ?only=rivers,air  limits the layers; click an object to see its Selection on the right.
import type { PickingInfo } from '@deck.gl/core';
import { createHarness } from './harness.ts';
import createRivers from '../src/layers/feeds/rivers.ts';
import createAir from '../src/layers/feeds/air.ts';
import createPower from '../src/layers/feeds/power.ts';
import createSpace from '../src/layers/feeds/space.ts';
import createWarnings from '../src/layers/feeds/warnings.ts';
import type { LayerController } from '../src/core/types.ts';

const all: LayerController[] = [createRivers(), createAir(), createPower(), createSpace(), createWarnings()];
// ?t=<ISO> previews another moment: the harness lights the map for it and the layers' frame time is shifted
// (real propagation/data, only the clock moves; meta() lines still use the real clock).
const tParam = new URLSearchParams(location.search).get('t');
const shift = tParam ? Date.parse(tParam) - Date.now() : 0;
if (shift) for (const c of all) { const f = c.deckLayers.bind(c); c.deckLayers = (now: number) => f(now + shift); }
const only = new URLSearchParams(location.search).get('only')?.split(',');
const controllers = only ? all.filter((c) => only.includes(c.id)) : all;
const { map, overlay } = createHarness(controllers);

const panel = document.getElementById('panel')!;
const selEl = document.getElementById('sel')!;
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
setInterval(() => {
  panel.innerHTML = controllers.map((c) => {
    const m = c.meta();
    const stats = Object.entries(m.stats ?? {}).map(([k, v]) => `${esc(k)}: <b>${esc(String(v))}</b>`).join(' · ');
    const legend = (m.legend ?? []).map((l) => `<div><i style="background:${l.color}"></i>${esc(l.label)}${l.count != null ? ` (${l.count})` : ''}</div>`).join('');
    const upd = m.updated ? new Date(m.updated).toLocaleTimeString() : '–';
    return (shift && c === controllers[0] ? `<h3 style="color:#e8a23a">PREVIEW at ${esc(tParam!)}</h3>` : '') + `<h3>${esc(c.label)} <span class="st">[${c.group}] ${m.stale ? 'stale' : 'live'} · ${upd}${m.error ? ' · ' + esc(m.error) : ''}</span></h3>
      <div class="sum">${esc(m.summary)}</div><div class="st">${stats}</div>${legend}`;
  }).join('');
}, 1000);

map.on('click', (e) => {
  const info = (overlay as any).pickObject({ x: e.point.x, y: e.point.y, radius: 6 }) as PickingInfo | null;
  const sel = info ? controllers.map((c) => c.select?.(info) ?? null).find(Boolean) ?? null : null;
  controllers.forEach((c) => c.setSelected?.(sel?.key ?? null));
  selEl.textContent = sel ? `${sel.title}\n${sel.subtitle ?? ''}\n\n${sel.fields.map(([k, v]) => `${k}: ${v}`).join('\n')}` : '';
});
(window as any).__ctrls = controllers;
(window as any).__overlay = overlay;
