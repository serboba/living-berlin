// Shared helpers for the nature/sky plug-in layers (rivers, air, power, space, warnings): polling the feed envelope,
// a soft radial "glow" sprite for flat light pools, blending presets for night (additive) and day (normal), and
// small formatting helpers. Files starting with "_" are not loaded as layers.
import { IconLayer } from '@deck.gl/layers';
import { getJSON } from '../../core/types.ts';
import { themeFor } from '../../map/style.ts';

export interface Envelope<T> { updated: number | null; stale: boolean; error?: string | null; data: T | null }

/** Poll /api/feeds/<id> every `everyMs`; `onData` gets each envelope (also when data is null or on error). */
export function pollFeed<T>(id: string, everyMs: number, onData: (e: Envelope<T>) => void): () => void {
  let stopped = false;
  const tick = async () => {
    try {
      onData(await getJSON<Envelope<T>>(`/api/feeds/${id}`));
    } catch (e) {
      onData({ updated: null, stale: true, error: String(e instanceof Error ? e.message : e), data: null });
    }
  };
  void tick();
  const h = setInterval(() => { if (!stopped) void tick(); }, everyMs);
  return () => { stopped = true; clearInterval(h); };
}

export type RGB = [number, number, number];
export type RGBA = [number, number, number, number];

export function hexRgb(h: string): RGB {
  const s = h.replace('#', '');
  const n = parseInt(s.length === 3 ? s.split('').map((c) => c + c).join('') : s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbHex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export const mixRgb = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

/** Dark map? (cached by themeFor for 30 s). Night: additive light; day: normal alpha blending with more opacity. */
export const isDark = (nowMs = Date.now()) => themeFor(new Date(nowMs)).isDark;

/** deck.gl/luma parameters: additive blending (light adds up, never darkens), no depth writes. */
export const ADDITIVE = {
  depthWriteEnabled: false,
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'src-alpha',
  blendColorDstFactor: 'one',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha',
} as const;
/** Normal alpha blending without depth writes (for day). */
export const SOFT = {
  depthWriteEnabled: false,
  blend: true,
  blendColorOperation: 'add',
  blendColorSrcFactor: 'src-alpha',
  blendColorDstFactor: 'one-minus-src-alpha',
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha',
} as const;
export const blendFor = (dark: boolean) => (dark ? ADDITIVE : SOFT);

// ---------- glow sprite ----------
let atlas: HTMLCanvasElement | null = null;
/** 128×128 white radial gradients: 'glow' (soft falloff), 'ring' (thin soft ring), 'disc' (flat with soft rim). */
export function glowAtlas(): HTMLCanvasElement {
  if (atlas) return atlas;
  const S = 128;
  atlas = document.createElement('canvas');
  atlas.width = S * 3;
  atlas.height = S;
  const ctx = atlas.getContext('2d')!;
  const grad = (x: number, stops: [number, number][]) => {
    const g = ctx.createRadialGradient(x + S / 2, S / 2, 0, x + S / 2, S / 2, S / 2);
    for (const [o, a] of stops) g.addColorStop(o, `rgba(255,255,255,${a})`);
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, S, S);
  };
  grad(0, [[0, 1], [0.12, 0.82], [0.35, 0.38], [0.6, 0.12], [0.82, 0.03], [1, 0]]);
  grad(S, [[0, 0], [0.62, 0], [0.8, 0.85], [0.88, 0.5], [1, 0]]);
  grad(S * 2, [[0, 0.75], [0.55, 0.62], [0.8, 0.3], [1, 0]]);
  return atlas;
}
export const GLOW_MAPPING = {
  glow: { x: 0, y: 0, width: 128, height: 128, mask: true },
  ring: { x: 128, y: 0, width: 128, height: 128, mask: true },
  disc: { x: 256, y: 0, width: 128, height: 128, mask: true },
};

/** Flat light pools on the ground (or at a fixed height): size in metres = diameter. */
export function groundGlow<D>(p: {
  id: string;
  data: D[];
  position: (d: D) => [number, number] | [number, number, number];
  size: (d: D) => number;
  color: (d: D) => RGBA;
  icon?: 'glow' | 'ring' | 'disc';
  dark: boolean;
  opacity?: number;
  trigger?: unknown;
  pickable?: boolean;
  billboard?: boolean;
  minPixels?: number;
}) {
  return new IconLayer<D>({
    id: p.id,
    data: p.data,
    iconAtlas: glowAtlas() as any,
    iconMapping: GLOW_MAPPING,
    getIcon: () => p.icon ?? 'glow',
    getPosition: p.position as any,
    getSize: p.size,
    sizeUnits: p.billboard ? 'pixels' : 'meters',
    sizeMinPixels: p.minPixels ?? 0,
    billboard: p.billboard ?? false,
    getColor: p.color,
    opacity: p.opacity ?? 1,
    pickable: p.pickable ?? false,
    alphaCutoff: 0,
    parameters: blendFor(p.dark) as any,
    updateTriggers: { getColor: p.trigger, getSize: p.trigger, getPosition: p.trigger },
  });
}

/** Glyphs for TextLayers: printable ASCII plus German letters and the symbols the labels use (explicit, so the font
 * atlas is built once instead of being regrown on the fly). */
export const CHARSET = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), ...'äöüÄÖÜßéè°↑↓→·−±–'];

// ---------- formatting ----------
export function fmtAgo(ms: number, now = Date.now()): string {
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}
export function fmtTime(iso: string | number | null | undefined): string {
  if (iso == null) return '–';
  const d = new Date(iso);
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
}
export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  const d = new Date(iso);
  const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Europe/Berlin' });
  const day = d.toLocaleDateString('en-GB', { timeZone: 'Europe/Berlin' });
  const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString('en-GB', { timeZone: 'Europe/Berlin' });
  const label = day === today ? 'today' : day === tomorrow ? 'tomorrow' : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Berlin' });
  return `${label} ${fmtTime(iso)}`;
}
export function fmtDuration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.round(h / 24)} days`;
}
