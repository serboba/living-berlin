// "Focus views": one tap shows a single kind of moving thing (buses, U-Bahn, …) on a dimmed city.
// Shared contract between the HUD (which offers the views), main.ts (which hides unrelated layers and dims the
// map style) and the layers themselves (which filter and emphasise via LayerController.setFocus).
import type { Mode } from '../../../shared/transit.ts';

export type FocusId = 'all' | 'bus' | 'tram' | 'ubahn' | 'sbahn' | 'bikes';

export interface FocusView {
  id: FocusId;
  label: string;
  /** Transit modes shown in this view (transit views only) */
  modes?: Mode[];
  /** Controller ids that stay visible in this view (besides the weather atmosphere) */
  layers: string[];
  /** Accent colour of the view (button, highlight) */
  color: string;
}

export const FOCUS_VIEWS: FocusView[] = [
  { id: 'all', label: 'All', layers: [], color: '#ffffff' },
  { id: 'bus', label: 'Bus', modes: ['bus'], layers: ['transit', 'stations'], color: '#A5027D' },
  { id: 'tram', label: 'Tram', modes: ['tram'], layers: ['transit', 'stations'], color: '#D82020' },
  { id: 'ubahn', label: 'U-Bahn', modes: ['ubahn'], layers: ['transit', 'stations'], color: '#115D91' },
  { id: 'sbahn', label: 'S-Bahn & trains', modes: ['sbahn', 'rail'], layers: ['transit', 'stations'], color: '#008D4F' },
  { id: 'bikes', label: 'Bikes', layers: ['bikes'], color: '#40D678' },
];

export const focusView = (id: FocusId) => FOCUS_VIEWS.find((v) => v.id === id) ?? FOCUS_VIEWS[0];

type Listener = (f: FocusId) => void;
let current: FocusId = 'all';
const listeners = new Set<Listener>();

export const focus = {
  get: () => current,
  set(f: FocusId) {
    if (f === current) return;
    current = f;
    listeners.forEach((l) => l(f));
  },
  /** Subscribe; returns an unsubscribe function. */
  on(l: Listener) { listeners.add(l); return () => listeners.delete(l); },
};
// Debug hook (tests, console): window.__focus.set('bus')
(globalThis as { __focus?: typeof focus }).__focus = focus;
