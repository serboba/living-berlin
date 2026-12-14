// Rain radar for the engine's drape: Bright Sky's RADOLAN grid (DWD, 1 km cells on a polar stereographic grid) →
// one north-up RGBA image per frame over a lon/lat box. The engine lays that image flat over the city between the
// box's west/south/east/north (main.ts radar()), and its x/z are linear in lon/lat, so each output pixel is resampled
// from the grid by inverting the grid's corner mapping. Colours follow the classic app (web/src/layers/radar.ts).
// Values are never invented: pixels are bilinear interpolations of real cells, softened by a small blur.

/** Mirrors `RadarData` in server/src/connectors/brightsky-radar.ts. */
export interface RadarData {
  /** Grid corners NW, NE, SE, SW as [lon, lat]. */
  corners: [number, number][];
  width: number;
  height: number;
  /** Oldest first. `data`: base64 of width×height bytes, 0.01 mm per 5 min (clamped to 255). */
  frames: { t: string; forecast: boolean; data: string }[];
  source?: string;
}

/** 0.01 mm per 5 min → mm/h */
export const TO_MMH = 0.12;

// Colour ramp in mm/h → RGBA (alpha 0–1), as the classic app.
const RAMP: [number, number, number, number, number][] = [
  [0.04, 150, 195, 255, 0], [0.12, 160, 205, 255, 0.11], [0.4, 125, 185, 255, 0.2], [1.0, 85, 150, 255, 0.34], [2.5, 55, 115, 240, 0.52],
  [6, 70, 70, 220, 0.72], [12, 140, 60, 210, 0.8], [25, 220, 60, 160, 0.86], [50, 255, 140, 60, 0.9], [100, 255, 225, 120, 0.94],
];
function rampColor(mmh: number): [number, number, number, number] {
  if (mmh <= RAMP[0][0]) return [0, 0, 0, 0];
  for (let i = 1; i < RAMP.length; i++) {
    const b = RAMP[i];
    if (mmh <= b[0]) {
      const a = RAMP[i - 1], f = (Math.log(mmh) - Math.log(a[0])) / (Math.log(b[0]) - Math.log(a[0]));
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f, a[4] + (b[4] - a[4]) * f];
    }
  }
  const l = RAMP[RAMP.length - 1];
  return [l[1], l[2], l[3], l[4]];
}
const LUT_N = 1024, LUT = new Uint8ClampedArray(LUT_N * 4);
for (let i = 0; i < LUT_N; i++) { const c = rampColor((i / (LUT_N - 1)) ** 2 * 100); LUT.set([c[0], c[1], c[2], Math.round(c[3] * 255)], i * 4); }

export function decodeFrame(b64: string, n: number): Uint8Array {
  const s = atob(b64), out = new Uint8Array(n);
  for (let i = 0; i < n && i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The lon/lat box that holds the whole grid: [west, south, east, north]. */
export function gridBounds(c: [number, number][]): [number, number, number, number] {
  const lon = c.map((p) => p[0]), lat = c.map((p) => p[1]);
  return [Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)];
}

/** Grid position (u, v in 0..1, u east, v south) → lon/lat, bilinear in the four corners (as the classic app). */
function fwd(c: [number, number][], u: number, v: number): [number, number] {
  const [nw, ne, se, sw] = c;
  return [(nw[0] * (1 - u) + ne[0] * u) * (1 - v) + (sw[0] * (1 - u) + se[0] * u) * v, (nw[1] * (1 - u) + ne[1] * u) * (1 - v) + (sw[1] * (1 - u) + se[1] * u) * v];
}
/** lon/lat → grid position (u, v), by Newton steps on fwd(); the grid is nearly a parallelogram, so 3 steps are plenty. */
export function inverse(c: [number, number][], lon: number, lat: number, guess: [number, number] = [0.5, 0.5]): [number, number] {
  let [u, v] = guess;
  for (let k = 0; k < 4; k++) {
    const [x, y] = fwd(c, u, v), e = 1e-4, [xu, yu] = fwd(c, u + e, v), [xv, yv] = fwd(c, u, v + e);
    const a = (xu - x) / e, b = (xv - x) / e, cc = (yu - y) / e, d = (yv - y) / e, det = a * d - b * cc;
    if (!det) break;
    const dx = lon - x, dy = lat - y;
    u += (d * dx - b * dy) / det; v += (-cc * dx + a * dy) / det;
  }
  return [u, v];
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length), k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) { const row = y * w; let acc = 0; for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))]; for (let x = 0; x < w; x++) { tmp[row + x] = acc * k; acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]; } }
  for (let x = 0; x < w; x++) { let acc = 0; for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]; for (let y = 0; y < h; y++) { out[y * w + x] = acc * k; acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; } }
  return out;
}

/** Where each output pixel samples the grid: computed once per grid geometry and size. */
export interface Sampler { W: number; H: number; bounds: [number, number, number, number]; /** per pixel: grid x, grid y (cell units), or NaN outside */ gx: Float32Array; gy: Float32Array; edge: Float32Array }

export function sampler(d: Pick<RadarData, 'corners' | 'width' | 'height'>, size = 512): Sampler {
  const bounds = gridBounds(d.corners), [w, s, e, n] = bounds;
  // keep pixels square on the ground (x/z are linear in lon/lat, metres per degree differ)
  const ky = 111_275, kx = 111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180), aspect = ((e - w) * kx) / ((n - s) * ky);
  const W = aspect >= 1 ? size : Math.round(size * aspect), H = aspect >= 1 ? Math.round(size / aspect) : size;
  const gx = new Float32Array(W * H), gy = new Float32Array(W * H), edge = new Float32Array(W * H);
  let guess: [number, number] = [0.5, 0.5];
  for (let Y = 0; Y < H; Y++) {
    const lat = n - ((Y + 0.5) / H) * (n - s);
    for (let X = 0; X < W; X++) {
      const lon = w + ((X + 0.5) / W) * (e - w), i = Y * W + X, uv = inverse(d.corners, lon, lat, guess), [u, v] = uv;
      guess = uv;
      if (u < 0 || u > 1 || v < 0 || v > 1) { gx[i] = gy[i] = NaN; continue; }
      gx[i] = u * d.width - 0.5; gy[i] = v * d.height - 0.5;
      // fade out towards the grid's border so its square never shows
      edge[i] = Math.min(1, Math.min(u, 1 - u, v, 1 - v) / 0.07);
    }
  }
  return { W, H, bounds, gx, gy, edge };
}

/** One frame → RGBA pixels (north up), plus the wettest value seen (mm/h). */
export function renderRGBA(bytes: Uint8Array, d: Pick<RadarData, 'width' | 'height'>, sm: Sampler): { rgba: Uint8ClampedArray; maxMmH: number } {
  const { W, H, gx, gy, edge } = sm, w = d.width, h = d.height;
  let f: Float32Array = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = gx[i], y = gy[i];
    if (Number.isNaN(x)) continue;
    const cx = Math.min(w - 1, Math.max(0, x)), cy = Math.min(h - 1, Math.max(0, y)), x0 = Math.floor(cx), y0 = Math.floor(cy), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = cx - x0, fy = cy - y0;
    f[i] = (bytes[y0 * w + x0] * (1 - fx) + bytes[y0 * w + x1] * fx) * (1 - fy) + (bytes[y1 * w + x0] * (1 - fx) + bytes[y1 * w + x1] * fx) * fy;
  }
  f = boxBlur(boxBlur(f, W, H, 1), W, H, 1);
  const rgba = new Uint8ClampedArray(W * H * 4);
  let maxMmH = 0;
  for (let i = 0; i < W * H; i++) {
    const mmh = f[i] * TO_MMH;
    if (mmh <= 0.04 || Number.isNaN(gx[i])) continue;
    if (mmh > maxMmH) maxMmH = mmh;
    const li = Math.min(LUT_N - 1, Math.round(Math.sqrt(Math.min(1, mmh / 100)) * (LUT_N - 1))) * 4, e = edge[i], o = i * 4;
    rgba[o] = LUT[li]; rgba[o + 1] = LUT[li + 1]; rgba[o + 2] = LUT[li + 2]; rgba[o + 3] = LUT[li + 3] * e * e * (3 - 2 * e);
  }
  return { rgba, maxMmH: Math.round(maxMmH * 10) / 10 };
}

/** RGBA → a PNG data URL (browser only). The engine's drape loads it like any image. */
export function toDataUrl(rgba: Uint8ClampedArray, W: number, H: number): string {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  c.getContext('2d')!.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, W, H), 0, 0);
  return c.toDataURL('image/png');
}
