// Dims the base map for focus views (core/focus.ts) so the moving vehicles stand out.
// Placeholder: the focus agent implements the real dimming (buildings, roads, labels, water).
import type maplibregl from 'maplibre-gl';
import type { FocusId } from '../core/focus.ts';

export function applyFocus(_map: maplibregl.Map, _f: FocusId): void {}
