// Hover picking budget. deck.gl answers every pointer move (cursor, autoHighlight, hover labels) with a picking pass:
// it re-draws every pickable layer into an offscreen buffer and reads the pixels back synchronously, which stalls the
// GPU pipeline. Measured (perf pass, Dec 2026): with the default layers on, a pointer sweep added ~20–35% more
// triangles per frame plus a blocking readPixels every frame. So:
//  - while the camera moves (drag, zoom, fly-to) hover is not picked at all; the latest pointer position is picked
//    once the map comes to rest;
//  - otherwise at most one hover pick every HOVER_MS (the last position always gets picked, trailing).
// Clicks are not affected (they pick on their own, see onPick in main.ts).
import type { MapboxOverlay } from '@deck.gl/mapbox';
import type maplibregl from 'maplibre-gl';

const HOVER_MS = 90;

type PointerHandler = (event: { type: string }) => void;

export function budgetHoverPicking(overlay: MapboxOverlay, map: maplibregl.Map): void {
  const deck = (overlay as unknown as { _deck?: { _onPointerMove?: PointerHandler; __lbHover?: boolean } })._deck;
  if (!deck?._onPointerMove || deck.__lbHover) return;
  const orig = deck._onPointerMove;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { type: string } | null = null;
  const fire = () => {
    timer = null;
    if (!pending) return;
    if (map.isMoving()) return; // moveend fires it
    const e = pending;
    pending = null;
    last = performance.now();
    orig(e);
  };
  deck._onPointerMove = (e) => {
    if (e.type === 'pointerleave') { pending = null; if (timer) clearTimeout(timer); timer = null; orig(e); return; }
    pending = e;
    if (map.isMoving() || timer) return;
    const wait = HOVER_MS - (performance.now() - last);
    if (wait <= 0) fire();
    else timer = setTimeout(fire, wait);
  };
  map.on('moveend', () => { if (pending && !timer) timer = setTimeout(fire, Math.max(0, HOVER_MS - (performance.now() - last))); });
  deck.__lbHover = true;
}
