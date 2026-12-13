// Dev page for the "Move" plug-in layers: aircraft, e-scooters & bikes, roadworks.
// ?only=aircraft,sharing,roadworks limits the layers; ?pick=x,y clicks that pixel after load (screenshots).
import { createHarness } from './harness.ts';
import type { LayerController, Selection } from '../src/core/types.ts';
import createAircraft from '../src/layers/feeds/aircraft.ts';
import createSharing from '../src/layers/feeds/sharing.ts';
import createRoadworks from '../src/layers/feeds/roadworks.ts';

const q = new URLSearchParams(location.search);
const only = q.get('only')?.split(',');
const all: [string, LayerController][] = [['aircraft', createAircraft()], ['sharing', createSharing()], ['roadworks', createRoadworks()]];
const ctrls = all.filter(([k]) => !only || only.includes(k)).map(([, c]) => c);
const { map, overlay } = createHarness(ctrls);
(window as any).__ctrls = ctrls;
const info = document.getElementById('info')!;
let sel: Selection | null = null;
function pickAt(x: number, y: number) {
  const pick = overlay.pickObject({ x, y, radius: 6 });
  sel = null;
  for (const c of ctrls) { const s = pick ? c.select?.(pick) ?? null : null; c.setSelected?.(s && !sel ? s.key : null); if (s && !sel) sel = s; }
}
map.on('click', (e) => pickAt(e.point.x, e.point.y));
(window as any).__pick = pickAt;
setInterval(() => {
  const lines = ctrls.map((c) => { const m = c.meta(); return `${c.label}: ${m.summary}${m.error ? ` [${m.error}]` : ''}\n  ${JSON.stringify(m.stats ?? {})}\n  ${(m.legend ?? []).map((l) => `${l.label} ${l.count ?? ''}`).join(' | ')}`; });
  const s = sel ? `\n▶ ${sel.title}\n${sel.subtitle ?? ''}\n${sel.fields.map(([k, v]) => `${k}: ${v}`).join('\n')}` : '';
  info.textContent = `${lines.join('\n')}\nzoom ${map.getZoom().toFixed(2)}${s}`;
}, 500);

// ?follow=<hex>: keep the camera on that aircraft (dev only)
const follow = q.get('follow');
if (follow) {
  const air = all[0][1];
  setTimeout(() => {
    let s: Selection | null = null;
    try { s = air.select?.({ layer: { id: 'aircraft-halo' }, object: { a: { hex: follow } }, index: -1 } as any) ?? null; } catch { console.warn('follow: aircraft not found'); }
    if (!s) return;
    air.setSelected?.(s.key); sel = s;
    const tick = () => { const p = s.position(); if (p) map.jumpTo({ center: p }); requestAnimationFrame(tick); };
    tick();
  }, 4000);
}
