// Top-left brand card (the classic app's web/src/ui/brand.ts in the engine's style): wordmark with a Live tag, the
// Berlin clock, today's date, the weather chip (with an honest "unavailable" state) and the byline.
import { h } from '../../ui/dom.ts';
import type { Live } from '../../live/store.ts';
import type { Clock } from '../../ui/clock.ts';
import { icon, setText } from './util.ts';

const TZ = 'Europe/Berlin';
const fmtTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fmtDate = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
const COMPASS = (d: number) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round((((d % 360) + 360) % 360) / 45) % 8];
/** The engine's weather words (adapters/weather.ts `wx`) → the classic app's icons. */
const WX_ICON: Record<string, [string, string]> = { clear: ['sun', 'moon'], cloudy: ['cloud', 'cloud'], fog: ['fog', 'fog'], rain: ['rain', 'rain'], snow: ['snow', 'snow'], sleet: ['sleet', 'sleet'], thunder: ['thunder', 'thunder'] };
/** Past this the reading is called stale (the Worker polls every 5 minutes; the adapter keeps the last reading). */
const STALE_MS = 3 * 3600e3;

export function createBrand(live: Live, clock: Clock, night: () => boolean) {
  const hm = h('span', { class: 'lbh-hm' }), sec = h('span', { class: 'lbh-s' }), date = h('span', { class: 'lbh-date' });
  const tag = h('span', { class: 'lbh-live', title: 'Live data' }, h('i'), h('span', {}, 'Live'));
  const wIcon = h('span', { class: 'lbh-wx-ic' }), wTemp = h('span', { class: 'lbh-wx-t' }), wCond = h('span', { class: 'lbh-wx-c' }), wWind = h('span', { class: 'lbh-wx-w' });
  const wx = h('div', { class: 'lbh-wx', hidden: true }, wIcon, wTemp, h('span', { class: 'lbh-wx-text' }, wCond, wWind));
  const a = (t: string, href: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, t);
  // collapses to its top line (wordmark, a small clock, the Live tag), remembered across visits
  const mini = h('span', { class: 'lbh-mini-clock', 'aria-hidden': 'true' });
  const fold = h('button', { class: 'lbh-fold', type: 'button', 'aria-expanded': 'true', 'aria-label': 'Collapse the clock and weather', title: 'Collapse' }, icon('chevron', 'lb-ic lbh-chev'));
  const el = h('header', { class: 'lbh-brand lbh-glass' },
    h('div', { class: 'lbh-brand-top' }, h('h1', { class: 'lb-wordmark', 'aria-label': 'Living Berlin' }, h('span', { class: 'lb-wm-living' }, 'Living'), h('span', { class: 'lb-wm-berlin' }, 'Berlin')), mini, tag, fold),
    // the maker's byline sits right under the wordmark and stays in every state (collapsed, phone, landscape)
    h('p', { class: 'lbh-by' }, 'by ', a('Servet Bora Bayraktar', 'https://www.linkedin.com/in/servet-bora-bayraktar/'), h('span', { class: 'lbh-by-x' }, ' · ', a('Living World', 'https://world.pja.fyi'))),
    h('div', { class: 'lbh-brand-row' }, h('div', { class: 'lbh-clock', role: 'timer', 'aria-live': 'off', title: 'Local time in Berlin' }, hm, sec), date),
    wx);

  const setMin = (m: boolean) => { el.classList.toggle('is-min', m); fold.setAttribute('aria-expanded', String(!m)); fold.setAttribute('aria-label', m ? 'Show the clock and weather' : 'Collapse the clock and weather'); fold.title = m ? 'Expand' : 'Collapse'; };
  setMin(localStorage.getItem('lb.hud.brand') === 'min');
  fold.addEventListener('click', () => { const m = !el.classList.contains('is-min'); setMin(m); try { localStorage.setItem('lb.hud.brand', m ? 'min' : 'open'); } catch { /* private mode */ } });

  let lastIcon = '';
  const setIcon = (n: string) => { if (n !== lastIcon) { wIcon.replaceChildren(icon(n, 'lb-ic')); lastIcon = n; } };
  const renderWeather = () => {
    const w: any = clock.weather(), hs = live.health.get('weather'), now = Date.now();
    const heard = !!hs && hs.state !== 'starting';
    if (!w || w.tempC == null && !w.wx) {
      // nothing yet: hidden while the first request runs; once the feed has answered without data, say so
      wx.hidden = !heard; wx.classList.add('is-down'); wx.classList.remove('is-stale'); setIcon('cloud');
      setText(wTemp, '–°'); setText(wCond, 'Weather unavailable'); setText(wWind, 'The weather feed isn’t answering');
      wx.title = hs?.error ? `Weather feed: ${hs.error}` : 'The weather feed isn’t answering right now';
      return;
    }
    const t = live.env.get('weather')?.t ?? null, old = (hs?.state === 'stale' || hs?.state === 'error') && (t == null || now - t > STALE_MS);
    wx.hidden = false; wx.classList.remove('is-down'); wx.classList.toggle('is-stale', old);
    const pair = WX_ICON[w.wx] ?? ['cloud', 'cloud'];
    setIcon(w.wx === 'clear' && (w.cloud ?? 0) > 0.3 ? (night() ? 'partly-night' : 'partly-day') : pair[night() ? 1 : 0]);
    setText(wTemp, w.tempC == null ? '–°' : `${Math.round(w.tempC)}°`);
    const cond = w.wx === 'clear' && (w.cloud ?? 0) > 0.3 ? 'Partly cloudy' : String(w.text ?? w.wx ?? '');
    setText(wCond, old ? `${cond} · stale` : cond);
    setText(wWind, w.windMps == null ? '' : `Wind ${Math.round(w.windMps * 3.6)} km/h${w.windDir != null ? ' ' + COMPASS(w.windDir) : ''}`);
    wx.title = [...(w.sources ?? []), w.cloud != null ? `Cloud cover ${Math.round(w.cloud * 100)}%` : null, w.precipMmH ? `Precipitation ${w.precipMmH} mm/h` : null].filter(Boolean).join(' · ');
  };

  const tick = () => {
    const now = clock.now(), [H, M, S] = fmtTime.format(now).split(':');
    setText(hm, `${H}:${M}`); setText(mini, `${H}:${M}`); setText(sec, S ? `:${S}` : ''); setText(date, fmtDate.format(now));
    const replay = !clock.isLive; tag.classList.toggle('is-replay', replay); setText(tag.lastElementChild, replay ? 'Replay' : clock.preview || clock.lightOffset != null ? 'Preview' : 'Live');
    tag.classList.toggle('is-off', !live.connected); tag.title = live.connected ? 'Live data' : 'Reconnecting to the live feeds';
    renderWeather();
  };
  tick();
  return { el, tick };
}
