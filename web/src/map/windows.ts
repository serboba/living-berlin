// Procedural "lit windows" patterns for building walls at night. Generated in code (no sprite files) and added
// to the map with addImage; used through fill-extrusion-pattern once the sun is well below the horizon.
//
// Each image is an 8 × 8 grid of windows (large enough that the repeat is hard to spot) with: floor slabs, a mix of
// warm and cool light at varied brightness, some half-drawn curtains, the odd TV-blue room, whole floors that are dark
// or lit together (offices), and unlit panes that keep a faint sky reflection instead of a flat black.
import type maplibregl from 'maplibre-gl';
import { hexToRgb } from './palette.ts';

export const WINDOW_IMAGES = ['lb-win-warm', 'lb-win-sparse', 'lb-win-mixed', 'lb-win-office', 'lb-win-tower'] as const;

const SIZE = 64; // px (pixelRatio 2 → 32 css px): an 8 × 8 grid of windows
const CELL = 8;

// Deterministic PRNG so every load looks the same.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

interface WinSpec {
  seed: number;
  wall: string;
  /** Floor slab / spandrel line under each window row (a touch lighter or darker than the wall). */
  slab: string;
  /** Lit colours with weights. */
  lit: [string, number][];
  /** Unlit pane colour (dark glass with a faint sky reflection). */
  dark: string;
  /** Share of lit windows. */
  share: number;
  /** 0 = every window on its own, 1 = whole floors on/off together (offices). */
  floors: number;
  winW: number;
  winH: number;
  /** Chance a lit window has a curtain half drawn. */
  curtain: number;
}

function makeImage(o: WinSpec) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  const W = hexToRgb(o.wall), S = hexToRgb(o.slab), D = hexToRgb(o.dark);
  const L = o.lit.map(([c, w]) => [hexToRgb(c), w] as const);
  const total = L.reduce((a, [, w]) => a + w, 0);
  const pick = (x: number) => { for (const [c, w] of L) { if ((x -= w / total) <= 0) return c; } return L[L.length - 1][0]; };
  const r = rng(o.seed);
  const put = (x: number, y: number, c: readonly number[], k = 1) => {
    const i = (y * SIZE + x) * 4;
    data[i] = Math.min(255, c[0] * k); data[i + 1] = Math.min(255, c[1] * k); data[i + 2] = Math.min(255, c[2] * k); data[i + 3] = 255;
  };
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) put(x, y, y % CELL === CELL - 1 ? S : W);
  const n = SIZE / CELL;
  for (let gy = 0; gy < n; gy++) {
    // per floor: how lit this floor is (offices: mostly all or nothing)
    const floorOn = r() < o.share ? 1 : 0;
    for (let gx = 0; gx < n; gx++) {
      const own = r() < o.share;
      const on = r() < o.floors ? floorOn === 1 && r() < 0.92 : own;
      const ox = gx * CELL + Math.floor((CELL - o.winW) / 2), oy = gy * CELL + Math.max(0, Math.floor((CELL - 1 - o.winH) / 2));
      if (!on) {
        const k = 0.85 + 0.3 * r();
        for (let y = 0; y < o.winH; y++) for (let x = 0; x < o.winW; x++) put(ox + x, oy + y, D, k * (y === 0 ? 1.15 : 1));
        continue;
      }
      const c = pick(r());
      const k = 0.86 + 0.26 * r(); // dimmer and brighter rooms (clamped per channel, so bright ones go whiter)
      const curtain = r() < o.curtain ? (r() < 0.5 ? -1 : 1) : 0;
      for (let y = 0; y < o.winH; y++) {
        for (let x = 0; x < o.winW; x++) {
          // lintel shadow at the top, a curtain over one half (warm and dim)
          let f = k * (y === 0 ? 0.8 : 1);
          const half = curtain && (curtain < 0 ? x < o.winW / 2 : x >= o.winW / 2);
          if (half) f *= 0.68;
          put(ox + x, oy + y, c, f);
        }
      }
    }
  }
  return { width: SIZE, height: SIZE, data };
}

const WARM: [string, number][] = [['#ffcf86', 4], ['#ffb860', 3], ['#ffe2a8', 3], ['#ffc27a', 2], ['#fff0d2', 1.2], ['#9db8ff', 0.5]];
const IMAGES: Record<(typeof WINDOW_IMAGES)[number], WinSpec> = {
  // homes: mostly warm (2700 K), the odd neutral white or TV-blue room
  'lb-win-warm': { seed: 7, wall: '#1b2030', slab: '#161a26', lit: WARM, dark: '#151c2b', share: 0.5, floors: 0.15, winW: 4, winH: 5, curtain: 0.3 },
  // late night: only a few rooms still up
  'lb-win-sparse': { seed: 23, wall: '#1d2231', slab: '#171b28', lit: [['#ffc673', 3], ['#ffdca0', 2], ['#8fb0ff', 0.6]], dark: '#141a28', share: 0.24, floors: 0, winW: 4, winH: 5, curtain: 0.4 },
  // Altbau: tall narrow windows on a warmer plaster wall, warm and neutral light mixed
  'lb-win-mixed': { seed: 57, wall: '#221f27', slab: '#2a2630', lit: [['#ffd59a', 3], ['#fff1d6', 2], ['#ffbf6e', 2], ['#d6e4ff', 1]], dark: '#17171f', share: 0.45, floors: 0.1, winW: 4, winH: 6, curtain: 0.35 },
  // offices: cool white strip lights, whole floors on or off (cleaners, late shifts)
  'lb-win-office': { seed: 41, wall: '#1a2334', slab: '#222c40', lit: [['#dceaff', 3], ['#b8d2f7', 3], ['#fff4dc', 1.2], ['#e8f0ff', 2]], dark: '#141c2c', share: 0.5, floors: 0.85, winW: 6, winH: 4, curtain: 0 },
  // glass towers: big panes, mostly dim blue-green glass, a few lit floors
  'lb-win-tower': { seed: 91, wall: '#1a2232', slab: '#121826', lit: [['#cfe4ff', 3], ['#a6c6ee', 2], ['#fff0cf', 1]], dark: '#1c2a3e', share: 0.36, floors: 0.9, winW: 7, winH: 6, curtain: 0 },
};

/** Add the window images to the map's current style if missing. Safe to call repeatedly. */
export function ensureWindowImages(map: maplibregl.Map): void {
  for (const id of WINDOW_IMAGES) {
    if (!map.hasImage(id)) map.addImage(id, makeImage(IMAGES[id]), { pixelRatio: 2 });
  }
}
