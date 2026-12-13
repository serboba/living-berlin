// Dev page for the City layers: ?only=food,markets,landmarks to pick; click to select; info panel shows meta().
import { createHarness } from './harness.ts';
import createFood from '../src/layers/feeds/city-food.ts';
import createMarkets from '../src/layers/feeds/city-markets.ts';
import createLandmarks from '../src/layers/feeds/city-landmarks.ts';

const only = new URLSearchParams(location.search).get('only')?.split(',');
const all = [createFood(), createMarkets(), createLandmarks()];
const ctrls = only ? all.filter((c) => only.includes(c.id)) : all;
const { map, overlay } = createHarness(ctrls);
(window as any).__city = ctrls;
const info = document.getElementById('info')!;
let sel: { title: string; subtitle?: string; fields: [string, string][] } | null = null;
(window as any).__pick = (x: number, y: number) => {
  const pick = overlay.pickObject({ x, y, radius: 6 });
  sel = null;
  for (const c of ctrls) {
    const s = pick ? c.select?.(pick) ?? null : null;
    c.setSelected?.(s?.key ?? null);
    if (s) sel = s;
  }
  return sel ? { title: sel.title, subtitle: sel.subtitle, fields: sel.fields } : null;
};
map.on('click', (e) => (window as any).__pick(e.point.x, e.point.y));
setInterval(() => {
  const lines = ctrls.map((c) => { const m = c.meta(); return `${c.label}: ${m.summary}\n  ${JSON.stringify(m.stats ?? {})}\n  ${(m.legend ?? []).map((l) => `${l.label} ${l.count}`).join(' | ')}`; });
  const s = sel ? `\n— ${sel.title}\n${sel.subtitle ?? ''}\n${sel.fields.map(([k, v]) => `${k}: ${v}`).join('\n')}` : '';
  info.textContent = `${lines.join('\n')}\nzoom ${map.getZoom().toFixed(2)}${s}`;
}, 500);

/** Dev/test helper: select the first pickable object of a layer in the current view. */
(window as any).__selectFirst = (layerId: string, nth = 0) => {
  const canvas = map.getCanvas();
  const picks = overlay.pickObjects({ x: 0, y: 0, width: canvas.clientWidth, height: canvas.clientHeight, layerIds: [layerId] });
  const pick = picks[Math.min(nth, picks.length - 1)];
  if (!pick) return null;
  for (const c of ctrls) {
    const s = c.select?.(pick) ?? null;
    if (s) { c.setSelected?.(s.key); sel = s; return { title: s.title, subtitle: s.subtitle, color: s.color, fields: s.fields, pos: s.position() }; }
  }
  return null;
};
