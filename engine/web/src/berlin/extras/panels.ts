// The extras' small pieces of interface, ported from the classic map (web/src/ui/): the keyboard-shortcut list
// (overlays.ts), the intro tutorial with a spotlight (tutorial.ts), the rain radar timeline (timeline.ts), the power
// mix panel (layers/feeds/power.ts, which fed the HUD), "Near me" (nearby.ts) and a pick list for a tap that hits
// several things at once. Styles: extras.css. All feed text goes in through textContent (ui/dom.ts h()).
import { h } from '../../ui/dom.ts';
import type { RadarLoop } from '../feeds/radar-loop.ts';
import type { PowerReading } from '../adapters/power.ts';

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false });
export const hm = (t: number) => fmt.format(t);

/** A floating panel with a title and a close button; one of each kind at a time. */
export function sheet(id: string, title: string, body: Node[], onClose?: () => void): HTMLElement {
  document.getElementById(id)?.remove();
  const close = () => { el.remove(); onClose?.(); };
  const el = h('section', { id, class: 'xx-sheet', role: 'dialog', 'aria-label': title },
    h('div', { class: 'xx-head' }, h('h2', {}, title), h('button', { class: 'xx-x', 'aria-label': 'Close', onclick: close }, '×')), ...body);
  document.body.append(el); return el;
}

// ------------------------------------------------------------------ keyboard shortcuts
export const SHORTCUTS: [string, string][] = [
  ['Drag · right-drag · scroll', 'Move · turn and tilt · zoom'],
  ['W A S D / arrows', 'Move'], ['Q / E', 'Turn'], ['R / F', 'Tilt'], ['+ / −', 'Zoom'],
  ['1 – 8', 'Fly to a camera view (Overview, Mitte, Alexanderplatz, …)'],
  ['/', 'Search'], ['L', 'Layers'], ['P', 'Places, views and tours'], ['T', 'Time of day, seasons and playback'],
  ['O', 'Fly-through: slow orbit around the view'], ['M', 'Ambient mode: the camera wanders by itself'], ['C', 'Play a guided tour as a film'],
  ['V', '2D / 3D'], ['N', 'North up'], ['B', 'Divided Berlin, 1945–1990'], ['G', 'Near me'], ['U', 'Underground view'],
  ['Space', 'Play or pause the rain radar'], ['H', 'Hide or show the interface'], ['Esc', 'Close, stop following'], ['?', 'This list'],
];
export function shortcutsPanel() {
  return sheet('xx-keys', 'Keyboard shortcuts', [h('dl', { class: 'xx-keys' }, ...SHORTCUTS.flatMap(([k, v]) => [h('dt', {}, ...k.split(' / ').flatMap((p, i) => (i ? [' / ', h('kbd', {}, p)] : [h('kbd', {}, p)]))), h('dd', {}, v)]))])
}

// ------------------------------------------------------------------ tutorial
export interface Step { title: string; text: string; target?: () => Element | null | 'map' }
const DONE = 'lb.tutorial';
export const tutorialDone = () => { try { return localStorage.getItem(DONE) === '1'; } catch { return true; } };
export function runTutorial(steps: Step[]) {
  document.querySelector('.xx-tour')?.remove();
  let i = 0;
  const spot = h('div', { class: 'xx-spot' }), title = h('h2', {}), text = h('p', {}), count = h('span', { class: 'xx-count' });
  const back = h('button', { onclick: () => go(i - 1) }, 'Back'), next = h('button', { class: 'pri', onclick: () => (i + 1 < steps.length ? go(i + 1) : end()) }, 'Next');
  const card = h('div', { class: 'xx-tcard', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'xx-top' }, count, h('button', { class: 'xx-skip', onclick: () => end() }, 'Skip')), title, text, h('div', { class: 'xx-nav' }, back, next));
  const el = h('div', { class: 'xx-tour' }, spot, card); document.body.append(el);
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') end(); else if (e.key === 'ArrowRight' || e.key === 'Enter') next.click(); else if (e.key === 'ArrowLeft' && i) go(i - 1); else return; e.preventDefault(); e.stopImmediatePropagation(); };
  addEventListener('keydown', key, true);
  function end() { try { localStorage.setItem(DONE, '1'); } catch { /* private mode */ } removeEventListener('keydown', key, true); removeEventListener('resize', lay); el.remove(); }
  function rect(): DOMRect | null {
    const t = steps[i].target?.(); if (t === 'map') { const s = Math.min(170, innerWidth * 0.4); return new DOMRect(innerWidth / 2 - s / 2, innerHeight * 0.5 - s / 2, s, s); }
    if (!t || !(t as HTMLElement).isConnected) return null; const r = t.getBoundingClientRect(); return r.width < 2 || r.height < 2 ? null : r;
  }
  function lay() {
    const r = rect(), W = innerWidth, H = innerHeight, cw = Math.min(340, W - 24);
    spot.hidden = !r; card.style.width = cw + 'px';
    if (!r) { card.style.left = `${(W - cw) / 2}px`; card.style.top = `${H * 0.32}px`; return; }
    Object.assign(spot.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
    const ch = card.offsetHeight || 160, below = r.bottom + 14 + ch < H, x = Math.max(12, Math.min(W - cw - 12, r.left + r.width / 2 - cw / 2));
    card.style.left = `${x}px`; card.style.top = `${below ? r.bottom + 14 : Math.max(12, r.top - 14 - ch)}px`;
  }
  function go(k: number) { i = Math.max(0, Math.min(steps.length - 1, k)); title.textContent = steps[i].title; text.textContent = steps[i].text; count.textContent = `${i + 1} of ${steps.length}`; back.disabled = i === 0; next.textContent = i + 1 < steps.length ? 'Next' : 'Done'; lay(); requestAnimationFrame(lay); next.focus(); }
  addEventListener('resize', lay); go(0);
}

// ------------------------------------------------------------------ radar timeline
export function radarTimeline(loop: RadarLoop, visible: () => boolean) {
  const play = h('button', { class: 'xx-play', 'aria-label': 'Play or pause the rain radar (Space)', onclick: () => loop.setPlaying(!loop.playing) });
  const range = h('input', { type: 'range', min: '0', max: '1', step: '1', 'aria-label': 'Radar time', oninput: (e: Event) => loop.seek(+(e.target as HTMLInputElement).value) }) as HTMLInputElement;
  const when = h('b', {}), kind = h('span', {}), split = h('i', { class: 'xx-fc' }), ends = h('div', { class: 'xx-ends' });
  const el = h('section', { class: 'xx-timeline', 'aria-label': 'Rain radar timeline', hidden: true }, play, h('div', { class: 'xx-tl' }, h('div', { class: 'xx-tlh' }, h('span', { class: 'xx-tt' }, 'Rain radar'), when, kind), h('div', { class: 'xx-track' }, split, range), ends));
  document.body.append(el);
  const draw = () => {
    const f = loop.frames, n = f.length; el.hidden = !visible() || n < 2; if (el.hidden) return;
    range.max = String(n - 1); if (loop.i >= 0) range.value = String(loop.i);
    play.textContent = loop.playing ? '❚❚' : '▶'; play.classList.toggle('on', loop.playing);
    const cur = f[Math.max(0, loop.i)], m = Math.round((cur.t - Date.now()) / 60e3);
    when.textContent = hm(cur.t); kind.textContent = `${cur.forecast ? 'forecast' : 'observed'} · ${Math.abs(m) < 3 ? 'now' : m < 0 ? `${-m} min ago` : `in ${m} min`}`; kind.className = cur.forecast ? 'fc' : '';
    const k = f.findIndex((x) => x.forecast); split.hidden = k < 0; if (k >= 0) split.style.left = `${((k - 0.5) / (n - 1)) * 100}%`;
    ends.replaceChildren(h('span', {}, hm(f[0].t)), h('span', {}, 'now ' + hm(f[Math.max(0, loop.now)].t)), h('span', {}, hm(f[n - 1].t)));
  };
  loop.onChange(draw); setInterval(draw, 1500);
  return { draw, el };
}

// ------------------------------------------------------------------ power mix
const COLOR: Record<string, string> = { wind: '#7cc8ff', solar: '#ffd24a', hydro: '#3f8cff', biomass: '#7ccf6a', lignite: '#a07a55', coal: '#6f7080', gas: '#ff8a5c', oil: '#c46a40', other: '#a0a8b8' };
const gw = (mw: number) => `${(mw / 1000).toFixed(1)} GW`;
/** One line for a status chip: "33% renewable · wind 13.3 GW · 9.1 ct/kWh". */
export function powerLine(d: PowerReading | undefined) {
  if (!d) return 'Power data loading';
  const price = d.price ? d.price.eurMwh / 10 : null;
  return `${d.renewableShareLoad != null ? `${Math.round(d.renewableShareLoad)}% renewable` : `${d.mix[0]?.label} leads`} · wind ${gw(d.windMw)}${d.solarMw > 50 ? ` · solar ${gw(d.solarMw)}` : ''}${price != null ? ` · ${price.toFixed(1)} ct/kWh` : ''}`;
}
export function powerPanel(d: PowerReading | undefined) {
  if (!d) return sheet('xx-power', 'Power grid', [h('p', { class: 'xx-q' }, 'The power data has not arrived yet (Energy-Charts, via the Worker). Try again in a minute.')]);
  const total = d.generationMw || 1, price = d.price ? d.price.eurMwh / 10 : null, hist = d.history.slice(-48);
  const W = 260, H = 46, t0 = hist[0]?.[0] ?? 0, t1 = hist[hist.length - 1]?.[0] ?? 1;
  const line = hist.map(([t, v]) => `${(((t - t0) / Math.max(1, t1 - t0)) * W).toFixed(1)},${(H - (v / 100) * H).toFixed(1)}`).join(' ');
  const spark = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); spark.setAttribute('viewBox', `0 0 ${W} ${H}`); spark.setAttribute('class', 'xx-spark');
  const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline'); pl.setAttribute('points', line); spark.append(pl);
  return sheet('xx-power', 'Power grid right now', [
    h('p', { class: 'xx-big' }, d.renewableShareLoad != null ? `${Math.round(d.renewableShareLoad)}%` : '–', h('span', {}, ' of demand from renewables')),
    h('div', { class: 'xx-bar' }, ...d.mix.filter((m) => m.mw / total >= 0.005).map((m) => h('i', { style: `flex:${m.mw};background:${COLOR[m.kind] ?? '#999'}`, title: `${m.label} ${gw(m.mw)}` }))),
    h('ul', { class: 'xx-mix' }, ...d.mix.filter((m) => m.mw / total >= 0.005).map((m) => h('li', {}, h('i', { style: `background:${COLOR[m.kind] ?? '#999'}` }), h('span', {}, m.label), h('b', {}, gw(m.mw)), h('em', {}, `${Math.round((m.mw / total) * 100)}%`)))),
    h('dl', { class: 'xx-dl' }, h('dt', {}, 'Generation'), h('dd', {}, gw(d.generationMw)), d.loadMw != null ? h('dt', {}, 'Demand') : null, d.loadMw != null ? h('dd', {}, gw(d.loadMw)) : null, price != null ? h('dt', {}, 'Day-ahead price') : null, price != null ? h('dd', {}, `${price.toFixed(1)} ct/kWh`) : null),
    hist.length > 2 ? h('div', { class: 'xx-q' }, `Renewable share, ${hm(t0)}–${hm(t1)}`) : null, hist.length > 2 ? spark : null,
    h('p', { class: 'xx-q' }, `Germany as a whole (no Berlin split), the 15 minutes from ${hm(Date.parse(d.t))}${d.stale ? ', source not responding' : ''}. Energy-Charts, Fraunhofer ISE; price Bundesnetzagentur | SMARD.de (CC BY 4.0).`),
  ].filter(Boolean) as Node[]);
}

// ------------------------------------------------------------------ pick list and near me
export interface Hit { id: string; name: string; kind: string; color: string; go: () => void }
/** A small list at the tapped point: the things under the finger, nearest first. */
export function pickList(x: number, y: number, hits: Hit[]) {
  document.getElementById('xx-pick')?.remove();
  const el = h('div', { id: 'xx-pick', role: 'menu', 'aria-label': 'Which one?' }, h('p', { class: 'xx-q' }, `${hits.length} things here`),
    ...hits.slice(0, 8).map((t) => h('button', { role: 'menuitem', onclick: () => { el.remove(); t.go(); } }, h('i', { style: `background:${t.color}` }), h('span', {}, t.name), h('em', {}, t.kind))));
  document.body.append(el);
  const w = el.offsetWidth, hh = el.offsetHeight; el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x + 12))}px`; el.style.top = `${Math.max(8, Math.min(innerHeight - hh - 8, y - 12))}px`;
  const off = (e: Event) => { if (!el.contains(e.target as Node)) { el.remove(); removeEventListener('pointerdown', off, true); } }; setTimeout(() => addEventListener('pointerdown', off, true), 0);
  (el.querySelector('button') as HTMLButtonElement | null)?.focus();
}

export interface NearRow { group: string; name: string; sub: string; d: number; go: () => void }
export const fmtDist = (m: number) => `${m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`} · ${Math.max(1, Math.round(m / 80))} min on foot`;
export function nearPanel(where: string, note: string | null, rows: NearRow[], weather: string | null) {
  const groups = [...new Set(rows.map((r) => r.group))];
  return sheet('xx-near', 'Near ' + where, [
    note ? h('p', { class: 'xx-q' }, note) : null, weather ? h('p', { class: 'xx-wx' }, weather) : null,
    ...groups.flatMap((g) => [h('h3', {}, g), ...rows.filter((r) => r.group === g).map((r) => h('button', { class: 'xx-row', onclick: r.go }, h('span', {}, r.name), h('em', {}, `${r.sub ? r.sub + ' · ' : ''}${fmtDist(r.d)}`)))]),
    rows.length ? null : h('p', { class: 'xx-q' }, 'Nothing loaded nearby yet.'),
  ].filter(Boolean) as Node[]);
}
