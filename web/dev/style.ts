// Dev page for the base-map style. Query params:
//   ?t=2026-12-13T12:00:00Z   force a time (otherwise now)
//   ?wx=clear|overcast|rain|snow|sleet|fog|storm   force a weather preset
//   ?ui=0                      hide the dev panel (for clean screenshots)
import { createHarness } from './harness.ts';
import { applyTimeOfDay, themeFor, type Weather } from '../src/map/style.ts';

const q = new URLSearchParams(location.search);
const PRESETS: Record<string, Weather> = {
  clear: { overcast: 0, fog: 0, precipitation: 'none', storm: false, wetness: 0 },
  overcast: { overcast: 0.95, fog: 0.1, precipitation: 'none', storm: false, wetness: 0 },
  rain: { overcast: 0.9, fog: 0.15, precipitation: 'rain', storm: false, wetness: 0.9 },
  snow: { overcast: 0.8, fog: 0.15, precipitation: 'snow', storm: false, wetness: 0.3 },
  sleet: { overcast: 0.9, fog: 0.2, precipitation: 'sleet', storm: false, wetness: 0.8 },
  fog: { overcast: 0.6, fog: 0.9, precipitation: 'none', storm: false, wetness: 0.2 },
  storm: { overcast: 1, fog: 0.2, precipitation: 'rain', storm: true, wetness: 1 },
};
const wx: Weather | undefined = q.get('wx') ? PRESETS[q.get('wx')!] : undefined;
const start = q.get('t') ? new Date(q.get('t')!) : new Date();

const { map } = createHarness([], { date: start });
let date = start;
const panel = document.getElementById('dev')!;
if (q.get('ui') === '0') panel.classList.add('hidden');

function render() {
  const th = themeFor(date, wx);
  Object.assign(panel.style, { background: th.panel, color: th.ink, border: `1px solid ${th.panelBorder}` });
  const local = date.toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' });
  panel.innerHTML = `<b style="color:${th.accent}">${th.mode.toUpperCase()}</b> · ${local} · sun ${th.sun.altitude.toFixed(1)}° / ${th.sun.azimuth.toFixed(0)}° · wx ${q.get('wx') ?? 'none'}
    <input id="scrub" type="range" min="0" max="1439" value="${minutes(date)}" />`;
  (document.getElementById('scrub') as HTMLInputElement).oninput = (e) => {
    const m = +(e.target as HTMLInputElement).value;
    const d0 = new Date(date);
    const berlinMidnight = new Date(d0.getTime() - minutes(d0) * 60000);
    date = new Date(berlinMidnight.getTime() + m * 60000);
    applyTimeOfDay(map, date, wx);
    render();
  };
}
function minutes(d: Date) {
  const [h, m] = d.toLocaleTimeString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
  return h * 60 + m;
}
map.on('style.load', () => applyTimeOfDay(map, date, wx));
render();
