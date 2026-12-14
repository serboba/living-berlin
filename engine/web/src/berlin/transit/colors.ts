// Line colours for the engine's transit map, as the classic app draws them (web/src/layers/transit.ts): the official
// BVG / S-Bahn Berlin line colour (shared/transit.ts LINE_COLORS, lineColor()), lifted by vivid() so lines and
// vehicles read on the night city and stay punchy by day. Pure: no DOM, no three.js (tests/transit-map.test.ts).
import { BUS_COLOR, FERRY_COLOR, LINE_COLORS, RAIL_COLOR, TRAM_COLOR, lineColor, lineKey, type Mode } from '../../../../../shared/transit.ts';

export type RGB = [number, number, number];
export { lineKey };

/** Mode of a route in the baked shapes.json (engine kinds: subway, lightrail, commuter, ferry, bus). */
export function bakedMode(type: string, name: string): Mode {
  if (type === 'subway') return /^S\d/.test(name) ? 'sbahn' : 'ubahn';
  if (type === 'lightrail') return 'tram';
  if (type === 'ferry') return 'ferry';
  if (type === 'bus') return 'bus';
  return /^S\d/.test(name) ? 'sbahn' : 'rail';
}

/**
 * Display colour of a line when the transit worker's route list (which the vehicles use) has not answered yet.
 * U-/S-Bahn: the official table. The rest: the BVG product colour (the bake's own tram colour is a placeholder).
 */
export function netColor(name: string, mode: Mode): string {
  if ((mode === 'ubahn' || mode === 'sbahn') && LINE_COLORS[name]) return LINE_COLORS[name];
  if (mode === 'tram') return TRAM_COLOR;
  if (mode === 'bus') return BUS_COLOR;
  if (mode === 'ferry') return FERRY_COLOR;
  if (mode === 'rail') return RAIL_COLOR;
  return lineColor(name, mode);
}

export const hexRgb = (h: string): RGB => { const s = h.replace('#', ''), f = s.length === 3 ? s.replace(/./g, (c) => c + c) : s; const n = parseInt(f.slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
export const rgbHex = (c: RGB) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

function toHSL([r, g, b]: RGB): RGB {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? 60 * (((g - b) / d) % 6) : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return [(h + 360) % 360, s, l];
}
function fromHSL([h, s, l]: RGB): RGB {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m].map((v) => Math.round(v * 255)) as RGB;
}
/** The classic app's colour pipeline: hue kept, lightness remapped 0→0.22, 1→0.92, saturation pushed up in proportion
 *  to itself (S2 #005F27 → #00B349, bus #95276E → #D32194; muted browns stay brown). */
export function vivid(c: RGB, lift = 0): RGB {
  const [h, s, l] = toHSL(c);
  const s2 = s < 0.08 ? s : Math.min(1, s + (1 - s) * 0.6 * s);
  const l2 = Math.min(0.94, 0.22 + 0.7 * l + lift);
  return fromHSL([h, s2, l2]);
}
export const vividHex = (h: string, lift = 0) => rgbHex(vivid(hexRgb(h), lift));

/** Black or white text on a badge of this colour. */
export const inkOn = (h: string) => { const [r, g, b] = hexRgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.6 ? '#12141c' : '#ffffff'; };

/** Delay colouring (an option): on time green → late red, early cyan, no live data grey. Seconds. */
export function delayColor(delay: number | null | undefined): string {
  if (delay == null) return '#8a94a6';
  if (delay < -60) return '#2bb3d9';
  if (delay < 60) return '#2fbf71';
  if (delay < 180) return '#a3c93a';
  if (delay < 300) return '#f2b233';
  if (delay < 600) return '#f07c22';
  return '#e03131';
}
/** Legend for the delay colouring, for the HUD. */
export const DELAY_LEGEND: [string, string][] = [['on time', '#2fbf71'], ['+1–3 min', '#a3c93a'], ['+3–5 min', '#f2b233'], ['+5–10 min', '#f07c22'], ['+10 min', '#e03131'], ['early', '#2bb3d9'], ['no live data', '#8a94a6']];
