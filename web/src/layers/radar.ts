// Rain radar: DWD RADOLAN 5-minute precipitation (via Bright Sky, served by /api/radar).
// Each frame is upsampled (bilinear ×5), softened with a small blur, coloured with an alpha ramp and kept as its own
// deck.gl BitmapLayer (textures stay on the GPU), so playback only changes layer opacities: two adjacent frames
// crossfade smoothly. Values are never invented: the grid is only interpolated between real cells.
import { BitmapLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import { getJSON, type LayerController, type LayerMeta, type RadarTimeline, type WeatherNow } from '../core/types.ts';
import { overlayBeforeId } from '../map/style.ts';

interface RadarData {
  corners: [number, number][]; // NW, NE, SE, SW as [lon, lat]
  width: number;
  height: number;
  frames: { t: string; forecast: boolean; data: string }[]; // bytes: 0.01 mm / 5 min
}
interface ApiRadar { updated: number | null; stale: boolean; error: string | null; data: RadarData | null }

const POLL_MS = 5 * 60_000;
const UPSAMPLE = 5;
const FRAME_MS = 620; // time per frame during playback
const FADE_MS = 420; // crossfade duration (≤ FRAME_MS)
const END_HOLD_MS = 1400; // pause on the last forecast frame before looping
const OPACITY = 0.88;
/** 0.01 mm per 5 min → mm/h */
const TO_MMH = 0.12;
const BERLIN = { west: 13.08, south: 52.34, east: 13.76, north: 52.68 };

// Colour ramp in mm/h → RGBA (alpha 0–1). Starts fully transparent so the faintest drizzle only tints the map.
const RAMP: [number, number, number, number, number][] = [
  [0.04, 150, 195, 255, 0],
  [0.12, 160, 205, 255, 0.11], // 1 unit: the faintest measurable drizzle
  [0.4, 125, 185, 255, 0.2],
  [1.0, 85, 150, 255, 0.34],
  [2.5, 55, 115, 240, 0.52],
  [6, 70, 70, 220, 0.72],
  [12, 140, 60, 210, 0.8],
  [25, 220, 60, 160, 0.86],
  [50, 255, 140, 60, 0.9],
  [100, 255, 225, 120, 0.94],
];

function rampColor(mmh: number): [number, number, number, number] {
  if (mmh <= RAMP[0][0]) return [0, 0, 0, 0];
  for (let i = 1; i < RAMP.length; i++) {
    const b = RAMP[i];
    if (mmh <= b[0]) {
      const a = RAMP[i - 1];
      // interpolate in log space: the ramp spans three orders of magnitude
      const f = (Math.log(mmh) - Math.log(a[0])) / (Math.log(b[0]) - Math.log(a[0]));
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f, a[4] + (b[4] - a[4]) * f];
    }
  }
  const l = RAMP[RAMP.length - 1];
  return [l[1], l[2], l[3], l[4]];
}

// 1024-entry lookup table over 0..100 mm/h on a sqrt scale (fine near zero, coarse at the top).
const LUT_N = 1024;
const LUT = new Uint8ClampedArray(LUT_N * 4);
for (let i = 0; i < LUT_N; i++) {
  const c = rampColor((i / (LUT_N - 1)) ** 2 * 100);
  LUT.set([c[0], c[1], c[2], Math.round(c[3] * 255)], i * 4);
}

function decode(b64: string, n: number): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(n);
  for (let i = 0; i < n && i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc * k;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc * k;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/** Grid bytes → smooth RGBA canvas (bilinear upsample, two box-blur passes ≈ gaussian, alpha ramp, soft edges). */
function renderFrame(bytes: Uint8Array, w: number, h: number): HTMLCanvasElement {
  const W = w * UPSAMPLE;
  const H = h * UPSAMPLE;
  let f: Float32Array = new Float32Array(W * H);
  for (let Y = 0; Y < H; Y++) {
    const gy = Math.min(h - 1, Math.max(0, (Y + 0.5) / UPSAMPLE - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = gy - y0;
    for (let X = 0; X < W; X++) {
      const gx = Math.min(w - 1, Math.max(0, (X + 0.5) / UPSAMPLE - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = gx - x0;
      const top = bytes[y0 * w + x0] * (1 - fx) + bytes[y0 * w + x1] * fx;
      const bot = bytes[y1 * w + x0] * (1 - fx) + bytes[y1 * w + x1] * fx;
      f[Y * W + X] = top * (1 - fy) + bot * fy;
    }
  }
  f = boxBlur(boxBlur(f, W, H, 2), W, H, 2);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const edge = W * 0.07; // fade out towards the grid border so the square never shows
  for (let Y = 0; Y < H; Y++) {
    const ey = Math.min(Y, H - 1 - Y) / edge;
    for (let X = 0; X < W; X++) {
      const mmh = f[Y * W + X] * TO_MMH;
      if (mmh <= 0.04) continue;
      const li = Math.min(LUT_N - 1, Math.round(Math.sqrt(Math.min(1, mmh / 100)) * (LUT_N - 1))) * 4;
      const e = Math.min(1, ey, Math.min(X, W - 1 - X) / edge);
      const o = (Y * W + X) * 4;
      px[o] = LUT[li];
      px[o + 1] = LUT[li + 1];
      px[o + 2] = LUT[li + 2];
      px[o + 3] = LUT[li + 3] * e * e * (3 - 2 * e);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// Berlin's twelve boroughs (approximate centres) to name where it rains.
const BOROUGHS: [string, number, number][] = [
  ['Mitte', 13.37, 52.53], ['Friedrichshain-Kreuzberg', 13.43, 52.505], ['Pankow', 13.42, 52.6],
  ['Charlottenburg-Wilmersdorf', 13.27, 52.5], ['Spandau', 13.18, 52.53], ['Steglitz-Zehlendorf', 13.23, 52.43],
  ['Tempelhof-Schöneberg', 13.38, 52.44], ['Neukölln', 13.45, 52.44], ['Treptow-Köpenick', 13.6, 52.42],
  ['Marzahn-Hellersdorf', 13.58, 52.53], ['Lichtenberg', 13.5, 52.53], ['Reinickendorf', 13.3, 52.6],
];

/** Precipitation type from the current DWD observation (the radar itself does not tell rain from snow). */
type Precip = 'rain' | 'snow' | 'sleet';

function intensityWord(mmh: number, kind: Precip = 'rain'): string {
  if (mmh < 0.5) return kind === 'rain' ? 'Drizzle' : `Light ${kind}`;
  if (mmh < 2.5) return `Light ${kind}`;
  if (mmh < 7.6) return `Moderate ${kind}`;
  if (mmh < 30) return `Heavy ${kind}`;
  return `Very heavy ${kind}`;
}
function precipOf(w: WeatherNow | null | undefined): Precip {
  if (w?.condition === 'snow' || w?.condition === 'sleet') return w.condition;
  if (w?.condition === 'rain' || w?.condition === 'thunderstorm' || w?.condition === 'hail') return 'rain';
  // dry at the station (radar echoes elsewhere): near freezing, precipitation falls as snow
  return w?.temperature != null && w.temperature <= 1 ? 'snow' : 'rain';
}

/** Lon/lat of grid cell (x, y) by bilinear interpolation of the four corners (fine at 120 km extent). */
function cellLonLat(c: [number, number][], w: number, h: number, x: number, y: number): [number, number] {
  const u = (x + 0.5) / w;
  const v = (y + 0.5) / h;
  const [nw, ne, se, sw] = c;
  const lon = (nw[0] * (1 - u) + ne[0] * u) * (1 - v) + (sw[0] * (1 - u) + se[0] * u) * v;
  const lat = (nw[1] * (1 - u) + ne[1] * u) * (1 - v) + (sw[1] * (1 - u) + se[1] * u) * v;
  return [lon, lat];
}

interface Summary { text: string; max: number; mean: number; wetShare: number }

function summarize(d: RadarData, frame: Uint8Array, kind: Precip): Summary {
  const { width: w, height: h, corners } = d;
  let n = 0, wet = 0, sum = 0, max = 0;
  const byBorough = new Map<string, number>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [lon, lat] = cellLonLat(corners, w, h, x, y);
      if (lon < BERLIN.west || lon > BERLIN.east || lat < BERLIN.south || lat > BERLIN.north) continue;
      n++;
      const v = frame[y * w + x] * TO_MMH;
      if (v <= 0) continue;
      wet++;
      sum += v;
      if (v > max) max = v;
      let best = '', bd = Infinity;
      for (const [name, blon, blat] of BOROUGHS) {
        const dd = ((lon - blon) * 0.61) ** 2 + (lat - blat) ** 2;
        if (dd < bd) { bd = dd; best = name; }
      }
      byBorough.set(best, (byBorough.get(best) ?? 0) + v);
    }
  }
  const wetShare = n ? wet / n : 0;
  const mean = wet ? sum / wet : 0;
  let text: string;
  if (wet === 0) text = 'Dry across Berlin';
  else if (wetShare > 0.6) text = `${intensityWord(mean, kind)} across Berlin`;
  else {
    const top = [...byBorough.entries()].sort((a, b) => b[1] - a[1])[0][0];
    text = `${intensityWord(max, kind)} over ${top}`;
  }
  return { text, max, mean, wetShare };
}

const smooth = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

export function createRadarLayer(): LayerController & RadarTimeline {
  let map: maplibregl.Map | null = null;
  let data: RadarData | null = null;
  let raw: Uint8Array[] = [];
  let images: (HTMLCanvasElement | null)[] = [];
  let gen = 0; // bumps on every new dataset (layer ids include it so deck makes fresh textures)
  let cur = 0;
  let prev = -1;
  let changedAt = 0;
  let isPlaying = true;
  let lastStep = 0;
  let summary: Summary | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading radar…' };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((cb) => { try { cb(); } catch (e) { console.error(e); } });

  function setCur(i: number, fade = true) {
    if (!data) return;
    const n = data.frames.length;
    i = ((i % n) + n) % n;
    if (i === cur) return;
    prev = fade ? cur : -1;
    cur = i;
    changedAt = performance.now();
    lastStep = changedAt;
    emit();
  }

  /** Render frames progressively: current one first, then outwards, a few per task to keep the UI responsive. */
  function renderAll(g: number) {
    if (!data) return;
    const n = data.frames.length;
    const order = [...Array(n).keys()].sort((a, b) => Math.abs(a - cur) - Math.abs(b - cur));
    const step = () => {
      if (g !== gen || !data) return;
      const t0 = performance.now();
      // ~one frame (≤ 8 ms of work) per task, so a new radar set (every 5 min) never stalls the animation
      while (order.length && performance.now() - t0 < 8) {
        const i = order.shift()!;
        if (!images[i]) images[i] = renderFrame(raw[i], data.width, data.height);
      }
      if (order.length) setTimeout(step, 0);
    };
    step();
  }

  async function poll() {
    try {
      const [r, w] = await Promise.all([
        getJSON<ApiRadar>('/api/radar'),
        getJSON<{ data: WeatherNow | null }>('/api/weather').catch(() => null),
      ]);
      const kind = precipOf(w?.data);
      if (r.data && r.data.frames.length) {
        const d = r.data;
        const keepT = data && !isPlaying ? data.frames[cur]?.t : null;
        data = d;
        raw = d.frames.map((f) => decode(f.data, d.width * d.height));
        images = d.frames.map(() => null);
        gen++;
        const lastObserved = Math.max(0, d.frames.findLastIndex((f) => !f.forecast));
        const keep = keepT ? d.frames.findIndex((f) => f.t === keepT) : -1;
        cur = keep >= 0 ? keep : lastObserved;
        prev = -1;
        changedAt = lastStep = performance.now();
        summary = summarize(d, raw[lastObserved], kind);
        renderAll(gen);
        emit();
      }
      const legend = RAMP.filter((s) => [0.12, 1.0, 6, 25].includes(s[0])).map((s, i) => ({
        color: `rgb(${s[1]},${s[2]},${s[3]})`,
        label: ['Drizzle', 'Light', 'Heavy', 'Extreme'][i] + ` · ${s[0] < 1 ? s[0].toFixed(1) : s[0]}+ mm/h`,
      }));
      meta = {
        updated: r.updated,
        stale: r.stale,
        error: r.error,
        summary: summary?.text ?? (r.error ? 'Radar unavailable' : 'No radar data'),
        stats: summary
          ? { Peak: `${summary.max.toFixed(1)} mm/h`, Mean: `${summary.mean.toFixed(1)} mm/h`, Coverage: `${Math.round(summary.wetShare * 100)}%` }
          : undefined,
        legend,
      };
    } catch (e) {
      meta = { ...meta, stale: true, error: String(e) };
    }
  }

  const ctrl: LayerController & RadarTimeline = {
    id: 'radar',
    label: 'Rain radar',
    visible: true,
    start(m) {
      map = m;
      void poll();
      setInterval(poll, POLL_MS);
    },
    setVisible(v) { ctrl.visible = v; },
    meta: () => meta,
    deckLayers() {
      if (!data || !ctrl.visible) return [];
      const now = performance.now();
      const n = data.frames.length;
      if (isPlaying && images[(cur + 1) % n]) {
        const hold = cur === n - 1 ? END_HOLD_MS : FRAME_MS;
        if (now - lastStep >= hold) setCur(cur + 1);
      }
      const e = prev >= 0 ? smooth((now - changedAt) / FADE_MS) : 1;
      if (e >= 1) prev = -1;
      const [nw, ne, se, sw] = data.corners;
      const bounds = [sw, nw, ne, se] as [number, number][];
      const beforeId = map ? overlayBeforeId(map) : undefined;
      // Close up the 1 km grid is just a uniform tint: let the streets show through.
      const zoomFade = map ? 1 - 0.5 * smooth((map.getZoom() - 12.5) / 2.5) : 1;
      const layers: Layer[] = [];
      images.forEach((img, i) => {
        if (!img) return;
        const op = i === cur ? e : i === prev ? 1 - e : 0;
        layers.push(new BitmapLayer({
          id: `radar-${gen}-${i}`,
          image: img,
          bounds: bounds as any,
          opacity: op * OPACITY * zoomFade,
          visible: op > 0.001,
          pickable: false,
          textureParameters: { minFilter: 'linear', magFilter: 'linear' },
          parameters: { depthWriteEnabled: false },
          beforeId,
        } as any));
      });
      return layers;
    },
    frames: () => data?.frames.map((f) => ({ t: new Date(f.t), forecast: f.forecast })) ?? [],
    frameIndex: () => cur,
    setFrame(i) { setCur(i); },
    playing: () => isPlaying,
    setPlaying(p) {
      if (p === isPlaying) return;
      isPlaying = p;
      lastStep = performance.now();
      emit();
    },
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return ctrl;
}
