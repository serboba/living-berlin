import { createHarness } from './harness.ts';
import { createBikesLayer } from '../src/layers/bikes.ts';

const bikes = createBikesLayer();
const { map, overlay } = createHarness([bikes]);
(window as any).__bikes = bikes;
const info = document.getElementById('info')!;
let sel = '';
map.on('click', (e) => {
  const pick = overlay.pickObject({ x: e.point.x, y: e.point.y, radius: 4 });
  const s = pick ? bikes.select!(pick) : null;
  bikes.setSelected!(s?.key ?? null);
  sel = s ? `${s.title}\n${s.subtitle}\n${s.fields.map(([k, v]) => `${k}: ${v}`).join('\n')}` : '';
});
setInterval(() => {
  const m = bikes.meta();
  info.textContent = `${m.summary}\n${JSON.stringify(m.stats ?? {})}\n${(m.legend ?? []).map((l) => `${l.label} ${l.count}`).join(' | ')}\nzoom ${map.getZoom().toFixed(2)}\n${sel}`;
}, 500);
