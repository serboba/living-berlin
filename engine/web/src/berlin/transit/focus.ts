// Focus views for the engine, as in the classic app (web/src/core/focus.ts, web/src/map/focus.ts): one tap shows a
// single kind of transport on a dimmed, desaturated city. The HUD calls setFocus(); the transit map (./map.ts) and the
// Fleet's dim hook listen. Also the "colour vehicles by delay" option. The state is pure and testable; nothing here
// touches the DOM or three.js.
import type { Mode } from '../../../../../shared/transit.ts';

export type FocusId = 'all' | 'bus' | 'tram' | 'ubahn' | 'sbahn' | 'rail' | 'ferry' | 'bikes';
export type ColorBy = 'line' | 'delay';

export interface FocusView {
  id: FocusId;
  label: string;
  /** Transit modes highlighted in this view (null: all of them, [] none) */
  modes: Mode[] | null;
  /** Accent colour of the view, for its button (BVG/VBB product colours) */
  color: string;
  /** Short icon text for a button */
  icon: string;
}

export const FOCUS_VIEWS: FocusView[] = [
  { id: 'all', label: 'All', modes: null, color: '#ffffff', icon: '•' },
  { id: 'bus', label: 'Bus', modes: ['bus'], color: '#A5027D', icon: 'Bus' },
  { id: 'tram', label: 'Tram', modes: ['tram'], color: '#D82020', icon: 'Tram' },
  { id: 'ubahn', label: 'U-Bahn', modes: ['ubahn'], color: '#115D91', icon: 'U' },
  { id: 'sbahn', label: 'S-Bahn', modes: ['sbahn'], color: '#008D4F', icon: 'S' },
  { id: 'rail', label: 'Regional', modes: ['rail'], color: '#E2001A', icon: 'RE' },
  { id: 'ferry', label: 'Ferry', modes: ['ferry'], color: '#0A8FB0', icon: 'F' },
  { id: 'bikes', label: 'Bikes', modes: [], color: '#40D678', icon: 'Bike' },
];
export const isFocusId = (f: unknown): f is FocusId => FOCUS_VIEWS.some((v) => v.id === f);
export const focusView = (f: FocusId) => FOCUS_VIEWS.find((v) => v.id === f) ?? FOCUS_VIEWS[0];

/** Is a transit mode highlighted in this view? ('all': everything; 'bikes': no transit mode) */
export function modeInFocus(mode: Mode | string | undefined, f: FocusId): boolean {
  const m = focusView(f).modes;
  return m === null ? true : !!mode && (m as string[]).includes(mode);
}

/** The moving thing an entity is, as far as focus goes. */
export interface FocusSubject { kind: string; source?: string; props?: Record<string, unknown> }
/** Should this vehicle (a Fleet track's entity) be dimmed in this view? Nothing is dimmed in 'all'. Transit vehicles
 *  outside the view's modes, and every other moving thing (planes, boats, ...), are. */
export function dimmed(e: FocusSubject, f: FocusId): boolean {
  if (f === 'all') return false;
  if (e.source === 'transit') return !modeInFocus(String(e.props?.mode ?? ''), f);
  return true;
}

/** The six modes as a mask (ubahn, sbahn, tram, bus, ferry, rail) for the line shader: 1 lit, 0 dimmed. */
export const MODE_ORDER: Mode[] = ['ubahn', 'sbahn', 'tram', 'bus', 'ferry', 'rail'];
export const focusMask = (f: FocusId): number[] => MODE_ORDER.map((m) => (modeInFocus(m, f) ? 1 : 0));

type Listener<T> = (v: T) => void;
let current: FocusId = 'all', colorBy: ColorBy = 'line';
/** "Network view": while a mode is in focus, the city goes almost black and white so only that network's lines,
 *  stations and running vehicles stay in colour. On by default; the user can switch back to the lighter dim. */
let network = (() => { try { return localStorage.getItem('lb.networkView') !== '0'; } catch { return true; } })();
const nl = new Set<Listener<boolean>>();
const fl = new Set<Listener<FocusId>>(), cl = new Set<Listener<ColorBy>>();

export const focus = {
  get: (): FocusId => current,
  /** Choose a view; unknown ids fall back to 'all'. Listeners hear only real changes. */
  set(f: FocusId) { const n = isFocusId(f) ? f : 'all'; if (n === current) return; current = n; fl.forEach((l) => l(n)); },
  /** Subscribe; returns an unsubscribe function. */
  on(l: Listener<FocusId>) { fl.add(l); return () => { fl.delete(l); }; },
  colorBy: (): ColorBy => colorBy,
  setColorBy(c: ColorBy) { const n = c === 'delay' ? 'delay' : 'line'; if (n === colorBy) return; colorBy = n; cl.forEach((l) => l(n)); },
  onColorBy(l: Listener<ColorBy>) { cl.add(l); return () => { cl.delete(l); }; },
  network: (): boolean => network,
  setNetwork(v: boolean) { if (v === network) return; network = v; try { localStorage.setItem('lb.networkView', v ? '1' : '0'); } catch { /* private mode */ } nl.forEach((l) => l(v)); },
  onNetwork(l: Listener<boolean>) { nl.add(l); return () => { nl.delete(l); }; },
};
/** Shorthands for the HUD. */
export const setFocus = (f: FocusId) => focus.set(f);
export const getFocus = () => focus.get();
export const onFocus = (l: Listener<FocusId>) => focus.on(l);
