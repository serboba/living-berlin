// Procedural "lit windows" patterns for building walls at night. Generated in code (no sprite files) and added
// to the map with addImage; used through fill-extrusion-pattern once the sun is well below the horizon.
import type maplibregl from 'maplibre-gl';
import { hexToRgb } from './palette.ts';

export const WINDOW_IMAGES = ['lb-win-warm', 'lb-win-sparse', 'lb-win-office'] as const;

const SIZE = 32; // px (pixelRatio 2 → 16 css px): a 4 × 4 grid of windows
const CELL = 8;

// Deterministic PRNG so every load looks the same.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function makeImage(seed: number, wall: string, lit: string[], dark: string, litShare: number, winW: number, winH: number) {
  const data = new Uint8Array(SIZE * SIZE * 4);
  const W = hexToRgb(wall), D = hexToRgb(dark);
  const L = lit.map(hexToRgb);
  const r = rng(seed);
  const put = (x: number, y: number, c: number[]) => {
    const i = (y * SIZE + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  };
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) put(x, y, W);
  for (let gy = 0; gy < SIZE / CELL; gy++) {
    for (let gx = 0; gx < SIZE / CELL; gx++) {
      const on = r() < litShare;
      const c = on ? L[Math.floor(r() * L.length)] : D;
      const ox = gx * CELL + Math.floor((CELL - winW) / 2), oy = gy * CELL + Math.floor((CELL - winH) / 2);
      for (let y = 0; y < winH; y++) for (let x = 0; x < winW; x++) put(ox + x, oy + y, c);
    }
  }
  return { width: SIZE, height: SIZE, data };
}

const IMAGES: Record<(typeof WINDOW_IMAGES)[number], () => ReturnType<typeof makeImage>> = {
  'lb-win-warm': () => makeImage(7, '#1a1f2b', ['#ffcf86', '#ffb860', '#ffe2a8'], '#121722', 0.5, 4, 5),
  'lb-win-sparse': () => makeImage(23, '#1c212d', ['#ffc673', '#ffdca0'], '#131823', 0.18, 4, 5),
  'lb-win-office': () => makeImage(41, '#1b2333', ['#cfe2ff', '#a9c8f5', '#fff1cf'], '#141b29', 0.55, 6, 4),
};

/** Add the window images to the map's current style if missing. Safe to call repeatedly. */
export function ensureWindowImages(map: maplibregl.Map): void {
  for (const id of WINDOW_IMAGES) {
    if (!map.hasImage(id)) map.addImage(id, IMAGES[id](), { pixelRatio: 2 });
  }
}
