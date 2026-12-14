// Rain radar: DWD RADOLAN 5-minute precipitation via Bright Sky (our Worker's `brightsky-radar` connector, /api/radar)
// → the env reading `radar` that the engine drapes over the city (main.ts radar(): `{ url, bounds }`, layer
// "Precipitation radar"). The grid is resampled in the browser into north-up images over its lon/lat box
// (feeds/radar.ts) and handed over as data URLs; `frames` (the last hour, then up to 2 h of
// forecast, each marked) are played by feeds/radar-loop.ts and scrubbed on the timeline (berlin/extras/timeline.ts).
//
// Bright Sky often answers 5xx. The Worker then keeps serving the last grid it got, marked stale. A radar picture is
// only "now" for a few minutes, so once the newest observed frame is older than MAX_AGE the drape is cleared
// (url null) instead of showing old rain as current; it comes back by itself when Bright Sky does.
import { defineAdapter } from '../adapter.ts';
import { decodeFrame, renderRGBA, sampler, toDataUrl, type RadarData, type Sampler } from '../feeds/radar.ts';

/** Newest observed frame older than this: no drape. */
const MAX_AGE = 25 * 60e3;
/** How much history the loop plays. */
const LOOP = 60 * 60e3;
/** How much of the forecast (Bright Sky's nowcast) the timeline offers. */
const AHEAD = 2 * 3600e3;

let sm: Sampler | null = null, smKey = '';
/** Rendered frames by content (a frame keeps its picture between polls). */
const cache = new Map<string, { url: string; maxMmH: number }>();

function picture(f: RadarData['frames'][number], d: RadarData) {
  const k = `${f.t}|${f.data.length}|${f.data.slice(-48)}`;
  let p = cache.get(k);
  if (!p) {
    const { rgba, maxMmH } = renderRGBA(decodeFrame(f.data, d.width * d.height), d, sm!);
    p = { url: toDataUrl(rgba, sm!.W, sm!.H), maxMmH };
    cache.set(k, p);
    if (cache.size > 72) cache.delete(cache.keys().next().value!);
  }
  return p;
}

export default defineAdapter<[RadarData]>({
  id: 'radar',
  urls: ['/api/radar'],
  intervalMs: 5 * 60e3,
  staleAfterMs: 30 * 60e3,
  map([f], { now }) {
    if (!f) return undefined; // the Worker did not answer: keep what is shown
    const d = f.data;
    const past = (d?.frames ?? []).filter((x) => !x.forecast && Date.parse(x.t) <= now + 60e3).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    const newest = past.length ? Date.parse(past[past.length - 1].t) : 0;
    if (!d || !newest || now - newest > MAX_AGE) {
      const why = !d ? 'no radar data' : `newest radar picture is from ${new Date(newest).toISOString().slice(11, 16)} UTC${f.error ? ` (${f.error})` : ''}`;
      return { env: [{ key: 'radar', value: { url: null, bounds: null, frames: [], note: why }, t: newest || f.updated || now, basis: 'observed' }] };
    }
    const geo = JSON.stringify([d.corners, d.width, d.height]);
    if (geo !== smKey) { sm = sampler(d); smKey = geo; cache.clear(); }
    const loop = past.filter((x) => Date.parse(x.t) >= newest - LOOP);
    const frames = loop.map((x) => ({ t: Date.parse(x.t), forecast: false, ...picture(x, d) }));
    const top = frames[frames.length - 1];
    // Bright Sky's nowcast after the newest picture, for the timeline (berlin/extras/timeline.ts): marked as forecast
    const ahead = d.frames.filter((x) => x.forecast && Date.parse(x.t) > newest && Date.parse(x.t) <= newest + AHEAD).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    frames.push(...ahead.map((x) => ({ t: Date.parse(x.t), forecast: true, ...picture(x, d) })));
    return {
      env: [{
        key: 'radar', t: newest, basis: 'observed',
        value: { url: top.url, bounds: sm!.bounds, t: newest, maxMmH: top.maxMmH, frames: frames.map(({ t, url, forecast }) => ({ t, url, forecast })), source: 'DWD RADOLAN via Bright Sky' },
      }],
    };
  },
  record: {
    name: 'Rain radar (RADOLAN)', provider: 'Deutscher Wetterdienst (DWD), RADOLAN composite, via Bright Sky and the Living Berlin Worker', category: 'weather',
    docs: 'https://brightsky.dev/docs/#/operations/getRadar', license: 'DWD: CC BY 4.0 (GeoNutzV); Bright Sky: MIT', dataType: 'JSON grid (1 km, 5 min)',
    updateFrequency: 'every 5 min', limitations: 'Drawn only while the newest picture is under 25 minutes old. Bright Sky is often unavailable (5xx); the drape then stays off.',
  },
});
