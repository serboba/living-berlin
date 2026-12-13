// Procedural cloud sprites: soft, noise-eroded puffs painted on a canvas atlas once (and again only when the
// lighting tint changes, at most every minute). No image assets.

export const SPRITE = 256;

/** Atlas slots. */
export const Sprite = { Cumulus0: 0, Cumulus1: 1, Cumulus2: 2, Stratus: 3, Cirrus: 4, Shadow: 5 } as const;
export type Sprite = number;
export const SPRITE_COUNT = 6;

export interface CloudTint {
  /** Sunlit top colour. */
  lit: [number, number, number];
  /** Shaded base colour. */
  shade: [number, number, number];
  /** Underside glow (city light at night), added to the base. */
  glow: [number, number, number];
}

// ---- tiny deterministic noise ----
function hash(x: number, y: number, s: number): number {
  let h = (x * 374761393 + y * 668265263 + s * 1442695040) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x: number, y: number, s: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, y: number, s: number, oct = 5): number {
  let f = 0, amp = 0.5, norm = 0;
  for (let i = 0; i < oct; i++) { f += amp * vnoise(x, y, s + i * 17); norm += amp; x *= 2.03; y *= 2.03; amp *= 0.5; }
  return f / norm;
}
export function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

type Blob = { x: number; y: number; r: number };

/** Density field of one sprite, 0..1 per pixel (cached: independent of tint). */
const densityCache = new Map<number, Float32Array>();

function blobsFor(kind: Sprite, seed: number): Blob[] {
  const rnd = mulberry32(seed);
  const blobs: Blob[] = [];
  if (kind === Sprite.Stratus) {
    for (let i = 0; i < 14; i++) blobs.push({ x: 0.12 + rnd() * 0.76, y: 0.5 + (rnd() - 0.5) * 0.12, r: 0.12 + rnd() * 0.1 });
  } else {
    // Cumulus: a row of big base puffs and smaller towers on top; flat-ish base.
    const n = 5 + Math.floor(rnd() * 3);
    for (let i = 0; i < n; i++) {
      const x = 0.22 + (i / (n - 1)) * 0.56 + (rnd() - 0.5) * 0.06;
      const towering = 1 - Math.abs(x - 0.5) * 1.6;
      blobs.push({ x, y: 0.6 - rnd() * 0.05, r: 0.11 + rnd() * 0.06 });
      blobs.push({ x: x + (rnd() - 0.5) * 0.1, y: 0.5 - towering * (0.1 + rnd() * 0.08), r: 0.08 + towering * 0.08 + rnd() * 0.04 });
    }
  }
  return blobs;
}

function density(kind: Sprite): Float32Array {
  const hit = densityCache.get(kind);
  if (hit) return hit;
  const N = SPRITE, d = new Float32Array(N * N), seed = 11 + kind * 101;
  if (kind === Sprite.Shadow) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N - 0.5, v = y / N - 0.5, r = Math.hypot(u * 1.1, v * 1.4);
      d[y * N + x] = (1 - sstep(0.12, 0.48, r)) * (0.75 + 0.25 * fbm(u * 4, v * 4, seed));
    }
  } else if (kind === Sprite.Cirrus) {
    // Wispy streaks: stretched noise along x, soft envelope.
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      const env = (1 - sstep(0.25, 0.5, Math.abs(u - 0.5))) * (1 - sstep(0.12, 0.36, Math.abs(v - 0.5 + 0.08 * Math.sin(u * 5))));
      const n = fbm(u * 3, v * 22 + fbm(u * 4, v * 4, seed + 3) * 3, seed);
      d[y * N + x] = env * sstep(0.45, 0.8, n);
    }
  } else {
    const blobs = blobsFor(kind, seed);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N;
      // Domain warp for billowy edges.
      const wu = u + (fbm(u * 5, v * 5, seed + 1) - 0.5) * 0.07, wv = v + (fbm(u * 5 + 9, v * 5, seed + 2) - 0.5) * 0.07;
      let f = 0;
      for (const b of blobs) { const q = 1 - Math.hypot(wu - b.x, wv - b.y) / b.r; if (q > 0) f += q * q; }
      const base = kind === Sprite.Stratus ? 1 : 1 - sstep(0.6, 0.72, v); // flat bottom
      const n = fbm(u * 7, v * 7, seed + 5);
      d[y * N + x] = sstep(0.12, 0.75, f * base * (0.7 + 0.6 * n) - 0.05);
    }
  }
  densityCache.set(kind, d);
  return d;
}

/** Paint the atlas for the given tint. Returns a new canvas (a new object so deck.gl re-uploads the texture). */
export function paintAtlas(t: CloudTint): HTMLCanvasElement {
  const N = SPRITE;
  const cv = document.createElement('canvas');
  cv.width = N * SPRITE_COUNT; cv.height = N;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(cv.width, N), px = img.data;
  for (let k = 0; k < SPRITE_COUNT; k++) {
    const d = density(k);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, a = d[i];
      const o = (y * cv.width + k * N + x) * 4;
      if (a <= 0.002) { px[o + 3] = 0; continue; }
      if (k === Sprite.Shadow) { px[o] = 0; px[o + 1] = 0; px[o + 2] = 0; px[o + 3] = a * 255; continue; }
      // Self-shadowing: how much cloud lies "above" (towards the light) this pixel.
      let occ = 0;
      for (let s = 1; s <= 4; s++) { const yy = y - s * 7; if (yy >= 0) occ += d[yy * N + x]; }
      occ /= 4;
      const v = y / N;
      let light = Math.max(0, Math.min(1, 1.05 - occ * 0.75 - Math.max(0, v - 0.45) * 0.9));
      if (k === Sprite.Cirrus) light = 0.9;
      // Underside glow strongest at the base.
      const glow = sstep(0.4, 0.7, v) * (1 - occ * 0.3);
      for (let c = 0; c < 3; c++) px[o + c] = Math.min(255, t.shade[c] + (t.lit[c] - t.shade[c]) * light + t.glow[c] * glow);
      // Thin, soft edges; denser core.
      px[o + 3] = Math.min(255, Math.pow(a, 1.25) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

export function iconMapping(): Record<string, { x: number; y: number; width: number; height: number; anchorX: number; anchorY: number }> {
  const m: Record<string, any> = {};
  for (let k = 0; k < SPRITE_COUNT; k++) m[k] = { x: k * SPRITE, y: 0, width: SPRITE, height: SPRITE, anchorX: SPRITE / 2, anchorY: SPRITE / 2 };
  return m;
}
