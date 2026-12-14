// The transit bar, right under the engine's top bar: one tap shows only U-Bahn, S-Bahn, trams, buses, regional trains,
// ferries or bikes; tap it again (or All) for everything. Plus a quick search field for stations and lines. The classic
// app's right rail (web/src/ui/focusbar.ts) as a glass bar; on a phone a compact row of chips that scrolls sideways.
// The active button carries the count of what it shows.
//
// The filtering itself is engine/web/src/berlin/transit/focus.ts's `setFocus(mode)` (built alongside this HUD). While
// that file is not there, a stub here does the same with the Fleet's visibility filter, so the buttons work either way.
import { h } from '../../ui/dom.ts';
import type { Fleet, Track } from '../../live/fleet.ts';
import { layer, saveLayers } from '../../live/layers.ts';
import type { ModeCounts } from './stats.ts';
import { icon, setText, fmtN } from './util.ts';

export type FocusMode = 'all' | 'bus' | 'tram' | 'ubahn' | 'sbahn' | 'rail' | 'ferry' | 'bikes';
interface FocusModule { focus?: { network(): boolean; setNetwork(v: boolean): void; onNetwork(cb: (v: boolean) => void): unknown }; setFocus(mode: FocusMode): void; getFocus?(): FocusMode; onFocus?(cb: (m: FocusMode) => void): void; isFocusId?(m: unknown): boolean }
// Picked up at build time if it exists (no import error while it does not).
const found = Object.values(import.meta.glob<FocusModule>('../transit/focus.ts', { eager: true }))[0];
export const focusModule: FocusModule | null = found && typeof found.setFocus === 'function' ? found : null;

const VIEWS: { id: FocusMode; label: string; icon: string; color: string; modes?: string[]; title: string }[] = [
  { id: 'ubahn', label: 'U-Bahn', icon: 'ubahn', color: '#4f8cf0', modes: ['ubahn'], title: 'Show only U-Bahn trains' },
  { id: 'sbahn', label: 'S-Bahn', icon: 'sbahn', color: '#3fbf6a', modes: ['sbahn'], title: 'Show only S-Bahn trains' },
  { id: 'tram', label: 'Tram', icon: 'tram', color: '#e0524a', modes: ['tram'], title: 'Show only trams' },
  { id: 'bus', label: 'Bus', icon: 'bus', color: '#b45ca8', modes: ['bus'], title: 'Show only buses' },
  { id: 'rail', label: 'Regional', icon: 'rail', color: '#f0503c', modes: ['rail'], title: 'Show only regional trains (RE, RB)' },
  { id: 'ferry', label: 'Ferry', icon: 'ferry', color: '#2fb3c9', modes: ['ferry'], title: 'Show only ferries' },
  { id: 'bikes', label: 'Bikes', icon: 'bike', color: '#5fc6e0', title: 'Show only bike and scooter sharing' },
  { id: 'all', label: 'All', icon: 'all', color: '#f4c13f', title: 'Show everything' },
];
// Two marks the classic icon set lacks.
const EXTRA_IC: Record<string, string> = {
  rail: '<rect x="6" y="3" width="12" height="13" rx="3"/><path d="M6 10h12M9 19l-2 2M15 19l2 2M9 13.5h.01M15 13.5h.01"/>',
  ferry: '<path d="M3 17c1.5 1.2 3 1.2 4.5 0s3-1.2 4.5 0 3 1.2 4.5 0 3-1.2 4.5 0"/><path d="M5 14l1-5h12l1 5M9 9V6h6v3"/>',
};
const modeIcon = (name: string) => {
  if (!EXTRA_IC[name]) return icon(name, 'lb-ic lbh-mode-ic');
  const t = document.createElement('template');
  t.innerHTML = `<svg class="lb-ic lbh-mode-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTRA_IC[name]}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
};

/** The stand-in for transit/focus.ts: hides transit vehicles of other modes through the Fleet's show filter. */
function stub(fleet: Fleet, changed: () => void): FocusModule {
  let cur: FocusMode = 'all'; const base = fleet.show;
  const pass = (t: Track) => {
    if (cur === 'all' || t.e.source !== 'transit' || t.e.id === fleet.selected) return true;
    if (cur === 'bikes') return false;
    return VIEWS.find((v) => v.id === cur)!.modes!.includes(String(t.e.props.mode));
  };
  fleet.show = (t) => base(t) && pass(t);
  return {
    setFocus(m) { cur = m; if (m === 'bikes' && !layer('bikes').on) { layer('bikes').on = true; saveLayers(); changed(); } },
    getFocus: () => cur,
  };
}

export function createModes(fleet: Fleet, changed: () => void, say: (s: string) => void, search: { input: (q: string) => void; focus: () => void }) {
  // transit/focus.ts for every mode it knows (all of them now, S-Bahn, Regional and Ferry included); the stand-in only if it is missing
  const local = stub(fleet, changed), ext = focusModule;
  const extKnows = (m: FocusMode) => !!ext && (ext.isFocusId ? ext.isFocusId(m) : true);
  let cur: FocusMode = ext?.getFocus?.() ?? 'all', mine = false;
  const counts = new Map<FocusMode, HTMLElement>();
  const btns = VIEWS.map((v) => {
    const n = h('span', { class: 'lbh-mode-n' }); counts.set(v.id, n);
    const b = h('button', { class: 'lbh-mode', type: 'button', 'data-focus': v.id, 'aria-pressed': 'false', title: v.title }, modeIcon(v.icon), h('span', { class: 'lbh-mode-l' }, v.label), n);
    b.style.setProperty('--view', v.color);
    b.addEventListener('click', () => set(cur === v.id && v.id !== 'all' ? 'all' : v.id));
    return b;
  });
  // network view toggle: shown while one mode is in focus; on = the city goes almost black and white
  const nf = ext?.focus;
  const net = h('button', { class: 'lbh-net', type: 'button', title: 'Network view: dim the city to grey so only this network stands out', 'aria-pressed': String(nf?.network() ?? true), hidden: !nf }, 'Dim city') as HTMLButtonElement;
  net.addEventListener('click', () => { if (nf) nf.setNetwork(!nf.network()); });
  nf?.onNetwork((v) => net.setAttribute('aria-pressed', String(v)));
  const field = h('input', { type: 'search', class: 'lbh-qs', placeholder: 'Station or line', autocomplete: 'off', spellcheck: false, enterkeyhint: 'search', 'aria-label': 'Search stations and lines' }) as HTMLInputElement;
  field.addEventListener('input', () => search.input(field.value));
  field.addEventListener('focus', () => search.focus());
  field.addEventListener('keydown', (e) => { if (e.key === 'Escape') { field.value = ''; field.blur(); } });
  const el = h('nav', { class: 'lbh-modes lbh-glass', 'aria-label': 'Public transport' },
    h('label', { class: 'lbh-qsl', title: 'Search stations and lines (/)' }, icon('search', 'lb-ic'), field),
    h('div', { class: 'lbh-mode-row', role: 'group', 'aria-label': 'Show only' }, ...btns), net);
  function set(m: FocusMode) {
    cur = m;
    mine = true;
    try { if (extKnows(m)) { local.setFocus('all'); ext!.setFocus(m); } else { ext?.setFocus('all'); local.setFocus(m); } } catch (e) { console.warn('[hud] setFocus', e); }
    mine = false;
    paint();
    say(m === 'all' ? 'Showing everything' : `Showing ${VIEWS.find((v) => v.id === m)!.title.replace(/^Show only /, '')}`);
  }
  ext?.onFocus?.((m) => { if (mine) return; cur = m; local.setFocus('all'); paint(); });
  let last: ModeCounts | null = null;
  function paint() {
    for (const b of btns) { const on = b.dataset.focus === cur; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('is-on', on); }
    el.classList.toggle('is-focused', cur !== 'all');
    if (!last) return;
    for (const v of VIEWS) {
      const n = v.id === 'bikes' ? last.bikes + last.scooters : v.modes ? v.modes.reduce((s, m) => s + (last!.counts[m] ?? 0), 0) : Object.values(last.counts).reduce((s, x) => s + x, 0);
      setText(counts.get(v.id), n ? fmtN(n) : '');
    }
  }
  return { el, field, update: (c: ModeCounts) => { last = c; paint(); }, set, get: () => cur };
}
