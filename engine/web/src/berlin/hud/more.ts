// The More drawer: what the classic app's More menu and dock offered (web/src/ui/focusbar.ts, overlays.ts), reachable
// from the engine's top bar. Camera tiles (fly-through, 2D/3D, north), Divided Berlin, tours, what's near, the rain
// radar, a link to this view, the tutorial, data & credits, keyboard shortcuts and the layer groups.
//
// Several of these are being built as their own features (berlin/extras/, the parity work). Each entry looks for a
// function of a known name exported from berlin/extras/*.ts (or on window.lbParity) when it is used, and falls back to a
// small stand-in here while it does not exist. FEATURES lists the names looked for.
import { h } from '../../ui/dom.ts';
import { icon } from './util.ts';
import { GROUPS, type Group } from './stats.ts';
import { TOURS } from '../../../../../shared/tours.ts';

/** Feature → function names looked for, in order. Each is called with the HUD context. */
export const FEATURES = {
  flythrough: ['toggleFlythrough', 'toggleFlyThrough'],
  twoD: ['toggle2D', 'toggle2d'],
  north: ['northUp', 'resetNorth'],
  divided: ['openDividedView', 'toggleDivided'],
  tutorial: ['startTutorial'],
  permalink: ['copyShareLink', 'copyPermalink'],
  shortcuts: ['openShortcuts', 'showShortcuts'],
  nearby: ['openNearMe', 'openNearby'],
  radar: ['toggleRadarPlay', 'toggleRadarTimeline'],
  cinematic: ['startCinematic'],
  viewpoints: ['openViewpoints'],
  power: ['openPowerPanel'],
} as const;
export type Feature = keyof typeof FEATURES;
const extras = import.meta.glob<Record<string, unknown>>('../extras/*.ts');

/** The parity feature's own function, if one is exported anywhere it is looked for. */
async function find(f: Feature): Promise<((...a: unknown[]) => unknown) | null> {
  const g = (globalThis as any).lbParity ?? {};
  for (const n of FEATURES[f]) if (typeof g[n] === 'function') return g[n];
  for (const load of Object.values(extras)) {
    try { const m = await load(); for (const n of FEATURES[f]) if (typeof m[n] === 'function') return m[n] as (...a: unknown[]) => unknown; } catch { /* a module that fails to load offers nothing */ }
  }
  return null;
}

export interface MoreOptions {
  /** arguments a feature's own function is called with (none by default) */
  args?: Partial<Record<Feature, () => unknown[]>>;
  /** stand-ins used while a feature has no function of its own; each returns a short line for the toast */
  stub: Partial<Record<Feature, () => string | void>>;
  state: { flythrough: () => boolean; flat: () => boolean; divided: () => boolean; radar: () => boolean };
  tours: () => void; ambient: () => void; sources: () => void; about: () => void; layers: (g: Group | 'All') => void;
  say: (s: string) => void; close: () => void;
  /** the rain radar timeline: shown or put away (remembered) */
  timeline?: { get: () => boolean; set: (v: boolean) => void };
  /** camera presets (the classic map's views 1–8) */
  presets?: { key: string; name: string; area: string; go: () => void }[];
}

export const SHORTCUTS: [string, string][] = [['/', 'Search'], ['L', 'Layers'], ['P', 'Places & tours'], ['T', 'Time, playback & time travel'], ['K', 'Cinema mode'], ['M', 'Ambient mode'], ['H', 'Hide the interface'], ['U', 'Underground view'], ['N', 'Face north'], ['W A S D', 'Move'], ['Q E · R F', 'Turn · tilt'], ['Drag · right-drag', 'Pan · rotate and tilt'], ['Scroll · pinch', 'Zoom'], ['Double-click a vehicle', 'Ride along'], ['Esc', 'Close, stop following, deselect'], ['?', 'About']];

export function createMore(o: MoreOptions) {
  const run = async (f: Feature, close = true, args?: unknown[]) => {
    const fn = await find(f);
    if (close) o.close();
    const fallback = () => { const s = o.stub[f]?.(); if (s) o.say(s); else if (!o.stub[f]) o.say('Not available yet.'); };
    try { if (fn) await fn(...(args ?? o.args?.[f]?.() ?? [])); else fallback(); } catch (e) { console.warn('[hud] ' + f, e); try { fallback(); } catch { /* nothing more to try */ } }
    if (!close) paint();
  };
  const tile = (ic: string, label: string, f: Feature, title: string) => h('button', { class: 'lbh-tile', type: 'button', title, 'data-f': f, onclick: () => void run(f, false) }, icon(ic, 'lb-ic'), h('span', {}, label));
  const item = (ic: string, label: string, fn: () => void, sub?: string) => h('button', { class: 'lbh-item', type: 'button', onclick: fn }, icon(ic, 'lb-ic'), h('span', {}, label, sub ? h('em', {}, sub) : null));
  const fly = tile('orbit', 'Fly-through', 'flythrough', 'Slowly circle the current view'), flat = tile('square', '2D', 'twoD', 'Flatten to a map seen from above'), north = tile('north', 'North', 'north', 'Turn back to north');
  const divided = item('g-city', 'Divided Berlin view', () => void run('divided', false), 'East and West, 1945–1990'), radar = item('rain', 'Rain radar timeline', () => { if (o.timeline) { o.timeline.set(!o.timeline.get()); paint(); } else void run('radar'); }, 'show or hide the bar under the map');
  const play = item('play', 'Play the rain radar', () => void run('radar'), 'the last two hours of DWD radar (Space)');
  const keys = h('dl', { class: 'lbh-keys', hidden: true }, ...SHORTCUTS.flatMap(([k, v]) => [h('dt', {}, h('kbd', {}, k)), h('dd', {}, v)]));
  const el = h('div', { class: 'lbh-more-menu' },
    h('div', { class: 'dh' }, h('h2', {}, 'More')),
    h('div', { class: 'lbh-tiles' }, fly, flat, north),
    h('div', { class: 'lbh-items' },
      item('play', 'Cinema mode', () => { o.close(); void import('../extras/showreel.ts').then((m) => m.toggleShowreel()); }, 'a narrated tour of everything, ready to record (K)'),
      item('locate', 'What’s near the view', () => void run('nearby', false)),
      item('tour', 'Tours', () => { o.close(); o.tours(); }, 'narrated walks'),
      item('play', 'Tour film', () => void run('cinematic'), 'a guided tour as a flight'),
      item('views', 'Viewpoints & sunset', () => void run('viewpoints')),
      item('g-sky', 'Power mix now', () => void run('power'), 'Energy-Charts'),
      divided, radar, play,
      item('play', 'Ambient mode', () => { o.close(); o.ambient(); }, 'M'),
      item('pin', 'Copy a link to this view', () => void run('permalink')),
      item('help', 'How it works', () => void run('tutorial')),
      item('info', 'Data sources & credits', () => { o.close(); o.sources(); }),
      item('keyboard', 'Keyboard shortcuts', () => void run('shortcuts', false)),
      keys),
    h('div', { class: 'dh' }, h('h2', {}, 'Tours as films')),
    h('div', { class: 'chips' }, ...TOURS.filter((t) => t.id !== 'viewpoints').map((t) => h('button', { type: 'button', title: 'Fly the tour as a film', onclick: () => void run('cinematic', true, [t.id]) }, t.title))),
    h('div', { class: 'dh' }, h('h2', {}, 'Layer groups')),
    h('div', { class: 'chips' }, ...(['All', ...GROUPS] as (Group | 'All')[]).map((g) => h('button', { type: 'button', onclick: () => o.layers(g) }, g))),
    o.presets?.length ? h('div', { class: 'dh' }, h('h2', {}, 'Fly to')) : null,
    o.presets?.length ? h('div', { class: 'chips' }, ...o.presets.map((p) => h('button', { type: 'button', title: `${p.area} (${p.key})`, onclick: () => { o.close(); p.go(); } }, p.name))) : null,
    h('div', { class: 'lbh-nearby', hidden: true }));
  function paint() {
    fly.classList.toggle('is-on', o.state.flythrough()); fly.setAttribute('aria-pressed', String(o.state.flythrough()));
    const f = o.state.flat(); flat.replaceChildren(icon(f ? 'cube' : 'square', 'lb-ic'), h('span', {}, f ? '3D' : '2D'));
    divided.classList.toggle('is-on', o.state.divided()); divided.setAttribute('aria-pressed', String(o.state.divided()));
    const tl = o.timeline ? o.timeline.get() : o.state.radar(); radar.classList.toggle('is-on', tl); radar.setAttribute('aria-pressed', String(tl));
  }
  return { el, paint, showKeys: () => { keys.hidden = !keys.hidden; }, nearbyBox: el.querySelector('.lbh-nearby') as HTMLElement, run };
}
