// Dev preview for the atmosphere layer. Live data by default.
// Preview overrides (dev page ONLY, clearly labelled): ?wx=rain|snow|sleet|none|storm|fog &rate=mm/h &cover=% &t=ISO time
//   e.g. /dev/atmosphere.html?wx=snow&cover=80#14/52.52/13.405/-17/65
import { createHarness } from './harness.ts';
import { createAtmosphere, type AtmospherePreview } from '../src/layers/atmosphere.ts';
import type { LayerController } from '../src/core/types.ts';

const q = new URLSearchParams(location.search);
let preview: AtmospherePreview | undefined;
if (q.has('wx') || q.has('cover') || q.has('rate')) {
  const wx = q.get('wx') ?? '';
  preview = { label: [wx, q.has('cover') ? `${q.get('cover')}% cloud` : ''].filter(Boolean).join(', ') || 'override' };
  if (wx === 'rain' || wx === 'snow' || wx === 'sleet' || wx === 'none') preview.kind = wx;
  if (wx === 'storm') { preview.kind = 'rain'; preview.storm = true; preview.rate = 6; }
  if (wx === 'fog') { preview.kind = 'none'; preview.fog = 0.85; }
  if (preview.kind === 'none') preview.rate = 0;
  if (q.has('rate')) preview.rate = +q.get('rate')!;
  else if (preview.kind && preview.kind !== 'none' && preview.rate === undefined) preview.rate = preview.kind === 'snow' ? 1 : 2;
  if (q.has('cover')) preview.cover = +q.get('cover')!;
  else if (preview.kind && preview.kind !== 'none') preview.cover = 100;
  if (q.has('t')) preview.date = new Date(q.get('t')!);
}

const atmo = createAtmosphere({ preview });
const { map } = createHarness([atmo as unknown as LayerController]);
atmo.onLightning((level) => { if (level > 0.15) console.debug('lightning', level.toFixed(2)); });

(window as any).__atmo = atmo;
const panel = document.getElementById('panel')!;
setInterval(() => {
  const m = atmo.meta();
  const g = atmo.weatherGrade();
  panel.innerHTML = (preview ? '<span class="preview">PREVIEW: not live data</span>\n' : '') +
    `<b>${m.summary}</b>\n` +
    Object.entries(m.stats ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') + '\n' +
    `grade: overcast ${g.overcast} · fog ${g.fog} · ${g.precipitation} · storm ${g.storm} · wet ${g.wetness}\n` +
    `updated ${m.updated ? new Date(m.updated).toLocaleTimeString() : '–'}${m.stale ? ' (stale)' : ''}${m.error ? ' · ' + m.error : ''}\n` +
    `zoom ${map.getZoom().toFixed(1)} pitch ${map.getPitch().toFixed(0)} · sprites ${atmo.stats().sprites} · particles ${atmo.stats().particles}`;
}, 500);
