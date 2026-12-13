// Time-of-day + weather palettes for the base map. Four sun keyframes (night, dusk/blue hour, golden hour,
// day) are interpolated by the real sun altitude, then live weather (overcast, fog, rain, snow, storm) is
// applied as colour transforms on top.

export type Rgb = [number, number, number];
export type ThemeMode = 'day' | 'golden' | 'dusk' | 'night';

export interface Weather {
  /** Cloud cover 0..1. */
  overcast: number;
  /** Fog / low visibility 0..1. */
  fog: number;
  precipitation: 'none' | 'rain' | 'snow' | 'sleet';
  storm: boolean;
  /** How wet the ground is 0..1 (rain now or recently). */
  wetness: number;
}

/** Everything a palette holds: colours are hex strings in the keyframes, numbers are numbers. */
export interface Palette {
  // ground
  land: string; landRes: string; landInd: string; landCom: string;
  park: string; grass: string; wood: string; cemetery: string; farmland: string; sand: string; pitch: string;
  water: string; waterEdge: string; waterway: string;
  // roads
  roadMotor: string; roadMajor: string; roadSecondary: string; roadMinor: string; roadPath: string;
  casing: string; casingMotor: string;
  glow: string; glowOpacity: number; rail: string; railOpacity: number;
  // buildings (4 variants per height class) + lit-window tint
  bLow: string[]; bMid: string[]; bTall: string[]; bLit: string[]; litMix: number;
  // labels
  labelInk: string; labelHalo: string; districtInk: string; waterInk: string; streetInk: string;
  // sky + light
  sky: string; horizon: string; fog: string;
  skyHorizonBlend: number; horizonFogBlend: number; fogGroundBlend: number; atmosphereBlend: number;
  lightColor: string; lightIntensity: number;
  snow: string;
  // HUD tokens
  accent: string; ink: string; inkMuted: string; panel: string; panelBorder: string;
}

const DAY: Palette = {
  land: '#ebe6dc', landRes: '#e7e1d5', landInd: '#e2dfda', landCom: '#ebe2d6',
  park: '#bcd59c', grass: '#c6dca8', wood: '#99bf84', cemetery: '#b6cc9f', farmland: '#e4e6c8', sand: '#efe3c3', pitch: '#b5d89c',
  water: '#78b6d6', waterEdge: '#b4dcef', waterway: '#86bfdc',
  roadMotor: '#fff1d2', roadMajor: '#ffffff', roadSecondary: '#fdfcf9', roadMinor: '#f8f6f1', roadPath: '#f2eee6',
  casing: '#d3cabb', casingMotor: '#d9b582',
  glow: '#ffffff', glowOpacity: 0, rail: '#a9a39a', railOpacity: 0.55,
  bLow: ['#f6f1e8', '#f1ebe0', '#f4eee6', '#ede6db'],
  bMid: ['#efebe5', '#e9e5df', '#f2ede5', '#e6e2dc'],
  bTall: ['#e6ebf1', '#dee6ee', '#ebeff4', '#dae2ec'],
  bLit: ['#f6f1e8', '#f1ebe0', '#e6ebf1'], litMix: 0,
  labelInk: '#4a4540', labelHalo: '#fbf8f2', districtInk: '#6b5f52', waterInk: '#2f6d91', streetInk: '#6a645c',
  sky: '#86bfe8', horizon: '#e9f1f5', fog: '#e9eef0',
  skyHorizonBlend: 0.6, horizonFogBlend: 0.6, fogGroundBlend: 0.35, atmosphereBlend: 0.7,
  lightColor: '#fff6e6', lightIntensity: 0.38,
  snow: '#f3f6f9',
  accent: '#e0663a', ink: '#1f2328', inkMuted: '#5d646c', panel: 'rgba(255,253,249,0.82)', panelBorder: 'rgba(40,40,40,0.10)',
};

const GOLDEN: Palette = {
  land: '#efdcc4', landRes: '#ecd5ba', landInd: '#e3d3c2', landCom: '#eed4b8',
  park: '#bfc68a', grass: '#c9cd95', wood: '#93a46f', cemetery: '#b5bb8c', farmland: '#e9dcb2', sand: '#f2d8ad', pitch: '#bdc98a',
  water: '#7ea6c2', waterEdge: '#f4cfa0', waterway: '#88aec8',
  roadMotor: '#fde2b6', roadMajor: '#fff3e2', roadSecondary: '#fcefdf', roadMinor: '#f7e9d7', roadPath: '#f0dfc9',
  casing: '#cfb293', casingMotor: '#d39a62',
  glow: '#ffd29a', glowOpacity: 0, rail: '#a38f7c', railOpacity: 0.5,
  bLow: ['#f8d9b2', '#f2d0a8', '#f6d8b8', '#eecca4'],
  bMid: ['#f2d4b4', '#ecceb0', '#f4d9bc', '#e8c9aa'],
  bTall: ['#f5dfc8', '#ecd6c4', '#f7e3cf', '#e6d2c4'],
  bLit: ['#f8d9b2', '#f2d0a8', '#f5dfc8'], litMix: 0,
  labelInk: '#5a4330', labelHalo: '#fbeedd', districtInk: '#7b5a3e', waterInk: '#3b6585', streetInk: '#6f5a46',
  sky: '#e8a97f', horizon: '#ffd6a0', fog: '#f4d4b0',
  skyHorizonBlend: 0.75, horizonFogBlend: 0.7, fogGroundBlend: 0.4, atmosphereBlend: 0.8,
  lightColor: '#ffc684', lightIntensity: 0.55,
  snow: '#f9eadc',
  accent: '#e0663a', ink: '#2b211a', inkMuted: '#6d5c4d', panel: 'rgba(255,248,238,0.82)', panelBorder: 'rgba(80,50,20,0.12)',
};

const DUSK: Palette = {
  land: '#3d4460', landRes: '#424862', landInd: '#3b4058', landCom: '#454a66',
  park: '#38504f', grass: '#3d5555', wood: '#2f4646', cemetery: '#3a4c4e', farmland: '#454a5c', sand: '#575566', pitch: '#3c5654',
  water: '#2c4d74', waterEdge: '#7f8fc4', waterway: '#36598a',
  roadMotor: '#d9a066', roadMajor: '#b29a8e', roadSecondary: '#8e8698', roadMinor: '#646883', roadPath: '#565a74',
  casing: '#2c3149', casingMotor: '#3a3348',
  glow: '#ffae5c', glowOpacity: 0.35, rail: '#7d7f9c', railOpacity: 0.45,
  bLow: ['#5b5f80', '#575b7b', '#60648a', '#535877'],
  bMid: ['#5e6386', '#596084', '#646a8e', '#565b7e'],
  bTall: ['#6670a0', '#5f6a9a', '#6c78a8', '#5c6696'],
  bLit: ['#c98f5e', '#d6a46c', '#8fa2d8'], litMix: 0.45,
  labelInk: '#e8e4f2', labelHalo: '#2c3048', districtInk: '#d9cde8', waterInk: '#a7c0ec', streetInk: '#c9c4da',
  sky: '#2e3768', horizon: '#d48a7c', fog: '#6a5f86',
  skyHorizonBlend: 0.8, horizonFogBlend: 0.75, fogGroundBlend: 0.45, atmosphereBlend: 0.8,
  lightColor: '#b6a4e0', lightIntensity: 0.4,
  snow: '#8f9bc0',
  accent: '#ff9a5a', ink: '#f2eef8', inkMuted: '#b3adc8', panel: 'rgba(30,32,54,0.78)', panelBorder: 'rgba(255,255,255,0.12)',
};

const NIGHT: Palette = {
  land: '#0e1422', landRes: '#111827', landInd: '#10151f', landCom: '#131a2a',
  park: '#0d1b1e', grass: '#0f1e21', wood: '#0a1719', cemetery: '#0e1a1d', farmland: '#111722', sand: '#171a24', pitch: '#0f1f22',
  water: '#0b2440', waterEdge: '#2f6a9a', waterway: '#0f2c4c',
  roadMotor: '#f2b35e', roadMajor: '#d99a4f', roadSecondary: '#a9783f', roadMinor: '#4a3f33', roadPath: '#2a2a2e',
  casing: '#0b0f18', casingMotor: '#1a1410',
  glow: '#ff9a3a', glowOpacity: 0.55, rail: '#4a5878', railOpacity: 0.55,
  bLow: ['#1b2232', '#1e2536', '#19202f', '#21293b'],
  bMid: ['#1d2537', '#212a3d', '#1b2334', '#252e42'],
  bTall: ['#26334d', '#2a3956', '#223049', '#2e3f5e'],
  bLit: ['#b9773a', '#d49a52', '#4f79b4'], litMix: 0.62,
  labelInk: '#d8dbe6', labelHalo: '#0b0f19', districtInk: '#c3b59f', waterInk: '#6f9fd0', streetInk: '#a9a294',
  sky: '#070b16', horizon: '#1c2846', fog: '#121a2e',
  skyHorizonBlend: 0.7, horizonFogBlend: 0.7, fogGroundBlend: 0.5, atmosphereBlend: 0.6,
  lightColor: '#8ea6e8', lightIntensity: 0.3,
  snow: '#3a4660',
  accent: '#ffb057', ink: '#eef1f8', inkMuted: '#98a0b4', panel: 'rgba(12,16,28,0.78)', panelBorder: 'rgba(255,255,255,0.10)',
};

/** Sun-altitude keyframes (degrees). */
const KEYS: [number, Palette, ThemeMode][] = [
  [-10, NIGHT, 'night'],
  [-4, DUSK, 'dusk'],
  [2.5, GOLDEN, 'golden'],
  [13, DAY, 'day'],
];

// ---------- colour helpers ----------
export function hexToRgb(h: string): Rgb {
  if (h.startsWith('rgb')) {
    const m = h.match(/[\d.]+/g)!.map(Number);
    return [m[0], m[1], m[2]];
  }
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
export function rgbToHex([r, g, b]: Rgb): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
export function mix(a: string, b: string, t: number): string {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
}
const lum = ([r, g, b]: Rgb) => 0.299 * r + 0.587 * g + 0.114 * b;
/** Move towards grey of the same brightness. */
export function desaturate(c: string, t: number): string {
  const v = lum(hexToRgb(c));
  return mix(c, rgbToHex([v, v, v]), t);
}
export function scale(c: string, k: number): string {
  const [r, g, b] = hexToRgb(c);
  return rgbToHex([r * k, g * k, b * k]);
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (t: number) => t * t * (3 - 2 * t);

function lerpPalette(a: Palette, b: Palette, t: number): Palette {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(a) as (keyof Palette)[]) {
    const va = a[k], vb = b[k];
    if (typeof va === 'number') out[k] = lerp(va, vb as number, t);
    else if (Array.isArray(va)) out[k] = va.map((c, i) => mix(c, (vb as string[])[i], t));
    else if (typeof va === 'string' && va.startsWith('rgba')) out[k] = t < 0.5 ? va : vb;
    else out[k] = mix(va as string, vb as string, t);
  }
  return out as unknown as Palette;
}

/** Base palette for a sun altitude, before weather. */
export function sunPalette(altitude: number): { palette: Palette; mode: ThemeMode } {
  if (altitude <= KEYS[0][0]) return { palette: KEYS[0][1], mode: 'night' };
  for (let i = 0; i < KEYS.length - 1; i++) {
    const [a0, p0, m0] = KEYS[i], [a1, p1, m1] = KEYS[i + 1];
    if (altitude <= a1) {
      const t = smooth((altitude - a0) / (a1 - a0));
      return { palette: lerpPalette(p0, p1, t), mode: t < 0.5 ? m0 : m1 };
    }
  }
  return { palette: KEYS[KEYS.length - 1][1], mode: 'day' };
}

export const CLEAR: Weather = { overcast: 0, fog: 0, precipitation: 'none', storm: false, wetness: 0 };

/** Apply live weather on top of a sun palette. `daylight` 0 (night) .. 1 (day) scales some effects. */
export function applyWeather(p0: Palette, wx: Weather, daylight: number): Palette {
  const p: Palette = { ...p0, bLow: [...p0.bLow], bMid: [...p0.bMid], bTall: [...p0.bTall], bLit: [...p0.bLit] };
  const storm = wx.storm ? 1 : 0;
  const oc = clamp01(Math.max(wx.overcast, storm));
  const fog = clamp01(wx.fog);
  const wet = clamp01(Math.max(wx.wetness, wx.precipitation === 'rain' || wx.precipitation === 'sleet' ? 0.8 : 0));
  const snow = wx.precipitation === 'snow' ? 0.85 : wx.precipitation === 'sleet' ? 0.35 : 0;
  const day = clamp01(daylight);

  const groundKeys = ['land', 'landRes', 'landInd', 'landCom', 'park', 'grass', 'wood', 'cemetery', 'farmland', 'sand', 'pitch'] as const;
  const roadKeys = ['roadMotor', 'roadMajor', 'roadSecondary', 'roadMinor', 'roadPath', 'casing', 'casingMotor'] as const;
  const bKeys = ['bLow', 'bMid', 'bTall'] as const;
  const map = (f: (c: string) => string, keys: readonly (keyof Palette)[]) => {
    for (const k of keys) {
      const v = p[k];
      if (Array.isArray(v)) (p as any)[k] = v.map(f);
      else (p as any)[k] = f(v as string);
    }
  };

  // Overcast: flatter, greyer, cooler. Kills the warm golden glow (desaturate + cool) mostly in daylight.
  if (oc > 0) {
    const cool = (c: string) => mix(desaturate(c, 0.55 * oc * (0.4 + 0.6 * day)), '#b8c0c8', 0.12 * oc * day);
    map(cool, [...groundKeys, ...roadKeys, ...bKeys, 'water', 'waterEdge', 'waterway']);
    // darker in the day only: the night stays as it is (street lights dominate)
    const dim = (c: string) => scale(c, 1 - 0.12 * oc * day);
    map(dim, [...groundKeys, ...bKeys]);
    p.sky = mix(p.sky, day > 0.3 ? '#9aa4ae' : mix('#1a1f2a', '#6a7280', day), 0.8 * oc);
    p.horizon = mix(p.horizon, day > 0.3 ? '#c9cfd4' : mix('#262c38', '#8a909a', day), 0.75 * oc);
    p.fog = mix(p.fog, day > 0.3 ? '#c6ccd1' : mix('#1c222e', '#868c96', day), 0.7 * oc);
    p.lightColor = mix(p.lightColor, '#dfe5ec', 0.8 * oc);
    p.lightIntensity *= 1 - 0.45 * oc;
    p.labelHalo = desaturate(p.labelHalo, 0.5 * oc);
  }
  // Rain / wetness: darker, more saturated ground; roads darker and glossier; water with more contrast.
  if (wet > 0) {
    const darker = (c: string) => scale(c, 1 - 0.14 * wet);
    map(darker, groundKeys);
    map((c) => scale(c, 1 - 0.22 * wet * day), ['roadMajor', 'roadSecondary', 'roadMinor', 'roadPath', 'roadMotor']);
    map((c) => scale(c, 1 - 0.1 * wet), bKeys);
    p.water = scale(p.water, 1 - 0.2 * wet);
    p.waterEdge = mix(p.waterEdge, '#e8f4ff', 0.35 * wet);
    // wet asphalt reflects street lights: stronger glow at night
    p.glowOpacity = Math.min(0.9, p.glowOpacity * (1 + 0.5 * wet));
  }
  // Snow: whiten ground, parks, roofs; cold blue sky.
  if (snow > 0) {
    const s = p.snow;
    map((c) => mix(c, s, snow * 0.85), groundKeys);
    map((c) => mix(c, s, snow * 0.45), ['roadMinor', 'roadPath', 'casing']);
    map((c) => mix(c, s, snow * 0.55), bKeys);
    p.wood = mix(p0.wood, s, snow * 0.6);
    p.sky = mix(p.sky, day > 0.3 ? '#b9cadc' : '#1d2638', 0.6 * snow);
    p.horizon = mix(p.horizon, day > 0.3 ? '#e4ecf4' : '#3a4760', 0.6 * snow);
    p.lightColor = mix(p.lightColor, '#e4eeff', 0.6 * snow);
  }
  // Fog: everything fades toward the fog colour; horizon closes in.
  if (fog > 0) {
    const fc = day > 0.3 ? mix(p.fog, '#d4d8db', 0.5) : p.fog;
    p.fog = fc;
    map((c) => mix(c, fc, 0.35 * fog), [...groundKeys, 'water', 'waterEdge', 'waterway', ...bKeys, ...roadKeys]);
    p.horizon = mix(p.horizon, fc, 0.8 * fog);
    p.sky = mix(p.sky, fc, 0.55 * fog);
    p.horizonFogBlend = lerp(p.horizonFogBlend, 1, fog);
    p.skyHorizonBlend = lerp(p.skyHorizonBlend, 1, fog);
    p.fogGroundBlend = lerp(p.fogGroundBlend, 0.05, fog);
    p.lightIntensity *= 1 - 0.35 * fog;
    p.glowOpacity = Math.min(0.9, p.glowOpacity * (1 + 0.4 * fog));
  }
  // Storm: dark, dramatic sky, everything a notch darker.
  if (storm) {
    p.sky = mix(p.sky, '#2b313c', 0.75);
    p.horizon = mix(p.horizon, '#5f6773', 0.6);
    map((c) => scale(c, 0.85), [...groundKeys, ...bKeys, 'water']);
    p.lightIntensity *= 0.7;
  }
  return p;
}
