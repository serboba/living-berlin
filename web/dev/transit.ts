// Dev preview for the transit layer: /dev/transit.html#zoom/lat/lon/bearing/pitch  (?select=<line name> picks a vehicle)
import { createHarness } from './harness.ts';
import { createTransitLayer } from '../src/layers/transit.ts';
import type { Selection } from '../src/core/types.ts';

const transit = createTransitLayer();
const { map, overlay } = createHarness([transit]);
const info = document.getElementById('info')!;
let selection: Selection | null = null;
let follow = false;

function show() {
  const m = transit.meta();
  let txt = `${m.summary}\n${(m.legend ?? []).map((l) => `${l.label} ${l.count ?? ''}`).join(' · ')}`;
  if (selection) {
    txt += `\n\n${selection.title}\n${selection.subtitle ?? ''}\n` + selection.fields.map(([k, v]) => `${k}: ${v}`).join('\n');
  }
  info.textContent = txt;
}
setInterval(show, 500);

map.on('click', (e) => {
  const pick = overlay.pickObject({ x: e.point.x, y: e.point.y, radius: 6 });
  selection = pick ? transit.select?.(pick) ?? null : null;
  transit.setSelected?.(selection?.key ?? null);
});

// ?select=U2 selects the vehicle of that line closest to the view centre (for screenshots); &follow=1 follows it
const params = new URLSearchParams(location.search);
const want = params.get('select');
follow = params.get('follow') === '1';
if (want) {
  const tryPick = () => {
    const c = map.getCenter();
    const canvas = map.getCanvas();
    let best: { sel: Selection; d: number } | null = null;
    for (const p of overlay.pickMultipleObjects({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2, radius: 400, depth: 400, layerIds: ['transit-vehicles'] }) ?? []) {
      const s = transit.select?.(p);
      if (!s || !s.title.startsWith(want)) continue;
      const pos = s.position();
      if (!pos) continue;
      const d = Math.hypot(pos[0] - c.lng, pos[1] - c.lat);
      if (!best || d < best.d) best = { sel: s, d };
    }
    if (!best) return setTimeout(tryPick, 1000);
    selection = best.sel;
    transit.setSelected?.(selection.key);
  };
  setTimeout(tryPick, 5000);
}
const tick = () => {
  const p = selection?.position();
  if (follow && p) map.setCenter(p);
  requestAnimationFrame(tick);
};
tick();
(window as any).__transit = transit;
