// Top-left brand block: wordmark, live Berlin clock and the weather chip.
import { h, setText, BERLIN_TZ } from './dom.ts';
import { icon, weatherIcon, weatherLabel, compassPoint } from './icons.ts';
import { wordmark } from './loading.ts';
import type { WeatherSource } from './types.ts';

const fmtTime = new Intl.DateTimeFormat('en-GB', { timeZone: BERLIN_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fmtDate = new Intl.DateTimeFormat('en-GB', { timeZone: BERLIN_TZ, weekday: 'long', day: 'numeric', month: 'long' });

export function createBrand(weather: WeatherSource | null) {
  const hm = h('span', { class: 'lb-clock-hm' });
  const sec = h('span', { class: 'lb-clock-s' });
  const date = h('span', { class: 'lb-date' });
  const clock = h('div', { class: 'lb-clock', role: 'timer', 'aria-live': 'off', title: 'Local time in Berlin' }, hm, sec);

  const wIcon = h('span', { class: 'lb-wx-icon' });
  const wTemp = h('span', { class: 'lb-wx-temp' });
  const wCond = h('span', { class: 'lb-wx-cond' });
  const wWind = h('span', { class: 'lb-wx-wind' });
  const chip = h('div', { class: 'lb-wx', hidden: true }, wIcon, wTemp, h('span', { class: 'lb-wx-text' }, wCond, wWind));

  const el = h('header', { class: 'lb-brand lb-glass' },
    h('div', { class: 'lb-brand-top' }, wordmark(), h('span', { class: 'lb-live-tag', title: 'Live data' }, h('i'), 'Live')),
    h('div', { class: 'lb-brand-row' }, clock, date),
    chip,
    h('p', { class: 'lb-byline' }, 'by ',
      h('a', { href: 'https://www.linkedin.com/in/servet-bora-bayraktar/', target: '_blank', rel: 'noopener', text: 'Servet Bora Bayraktar' }),
      ' · ', h('a', { href: 'https://world.pja.fyi', target: '_blank', rel: 'noopener', text: 'Living World' })),
  );

  let lastIcon = '';
  const renderWeather = () => {
    const w = weather?.get() ?? null;
    chip.hidden = !w;
    if (!w) return;
    const name = weatherIcon(w.icon, w.condition);
    if (name !== lastIcon) { wIcon.replaceChildren(icon(name, 'lb-ic lb-ic--wx')); lastIcon = name; }
    setText(wTemp, w.temperature == null ? '–°' : `${Math.round(w.temperature)}°`);
    setText(wCond, weatherLabel(w.icon, w.condition));
    setText(wWind, w.windSpeed == null ? '' : `Wind ${Math.round(w.windSpeed)} km/h ${compassPoint(w.windDirection)}`.trim());
    chip.title = [w.station && `Station ${w.station}`, w.cloudCover != null && `Cloud cover ${Math.round(w.cloudCover)}%`, w.precipitation ? `Precipitation ${w.precipitation} mm` : null].filter(Boolean).join(' · ');
  };
  weather?.onChange(renderWeather);
  renderWeather();

  const tick = (now: Date) => {
    const [H, M, S] = fmtTime.format(now).split(':');
    setText(hm, `${H}:${M}`);
    setText(sec, S ? `:${S}` : '');
    setText(date, fmtDate.format(now));
  };
  tick(new Date());
  return { el, tick };
}
