// Adaptive render resolution. The map's per-frame GPU cost grows with the canvas pixel count (3D buildings, deck
// layers, the night window pattern), so a large or high-DPI canvas on integrated graphics is fill-rate bound long
// before anything else. Two parts, after Living Boston's device tiers (web/src/engine/device.ts there):
//  - a starting pixel ratio: the device's, capped at 2 and at a pixel budget (~4.2 M canvas pixels), so a 1440×900
//    window on a 2× screen renders at 1.8× and a 4K-class canvas at ~1.4×;
//  - a frame-time governor: while frames take > ~24 ms (below ~42 fps) for 3 s in a row, step the ratio down
//    (2 → 1.75 → 1.5 → 1.25 → 1); after 20 s of fast frames step back up, and stay below a step that proved too slow.
// `?dpr=1.5` pins the ratio (no adaptation), for comparisons. Debug: window.__lbQuality.
import type maplibregl from 'maplibre-gl';

const MAX_DPR = 2;
const PIXEL_BUDGET = 4.2e6;
const STEPS = [2, 1.75, 1.5, 1.25, 1];
const SLOW_MS = 24;
const FAST_MS = 17.5;

const pinned = (() => {
  const v = parseFloat(new URLSearchParams(location.search).get('dpr') ?? '');
  return v >= 0.5 && v <= 3 ? v : null;
})();

/** The pixel ratio to create the map with. */
export function initialPixelRatio(): number {
  if (pinned) return pinned;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const css = Math.max(1, window.innerWidth * window.innerHeight);
  const budget = Math.sqrt(PIXEL_BUDGET / css);
  return Math.max(1, Math.min(dpr, Math.round(budget * 20) / 20));
}

/** Watch frame times and lower (or restore) the map's pixel ratio. */
export function adaptPixelRatio(map: maplibregl.Map): void {
  const start = initialPixelRatio();
  const state = { ratio: start, ceiling: start, frameMs: 16.7, slow: 0, fast: 0, changes: 0, log: [] as string[] };
  (window as unknown as { __lbQuality: typeof state }).__lbQuality = state;
  if (pinned || start <= 1) return;
  let last = performance.now(), acc = 0, n = 0, settle = last + 4000, raisedAt = 0;
  const set = (r: number, why: string) => {
    state.ratio = r; state.changes++;
    state.log.push(`${Math.round(performance.now() / 1000)}s ${why} → ${r}`);
    if (state.log.length > 20) state.log.shift();
    map.setPixelRatio(r);
    settle = performance.now() + 3000;
  };
  const tick = () => {
    requestAnimationFrame(tick);
    const now = performance.now(), dt = now - last;
    last = now;
    // hidden tab, a stall (tab switch, debugger) or a still map: don't count
    if (document.hidden || dt > 1000) { acc = n = 0; return; }
    acc += dt; n++;
    if (acc < 1000) return;
    state.frameMs = acc / n;
    acc = n = 0;
    if (now < settle) return;
    if (state.frameMs > SLOW_MS) { state.slow++; state.fast = 0; } else if (state.frameMs < FAST_MS) { state.fast++; state.slow = 0; } else { state.slow = 0; state.fast = 0; }
    if (state.slow >= 3 && state.ratio > 1) {
      state.slow = 0;
      // just raised and already slow again: that step is too much, stay below it
      if (now - raisedAt < 10_000) state.ceiling = state.ratio - 0.01;
      const next = STEPS.find((s) => s < state.ratio - 1e-6) ?? 1;
      set(next, `slow (${state.frameMs.toFixed(1)} ms)`);
    } else if (state.fast >= 20) {
      state.fast = 0;
      const step = [...STEPS].reverse().find((s) => s > state.ratio + 1e-6) ?? start;
      const up = Math.min(step, start, state.ceiling);
      if (up > state.ratio + 1e-6) { raisedAt = now; set(up, 'fast'); }
    }
  };
  requestAnimationFrame(tick);
}
