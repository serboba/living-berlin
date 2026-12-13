// Theme for a moment in time (+ optional live weather): sun position, interpolated palette, HUD tokens.
import { sunPosition, type SunPosition } from './sun.ts';
import { sunPalette, applyWeather, CLEAR, type Palette, type ThemeMode, type Weather } from './palette.ts';

export interface Theme {
  /** Nearest sun keyframe: 'day' (sun > ~8°), 'golden' (~0–8°), 'dusk' (blue hour, ~-7–0°), 'night'. */
  mode: ThemeMode;
  /** True when the map is dark (dusk or night): use light text on dark panels. */
  isDark: boolean;
  sun: SunPosition;
  /** 0 = full night, 1 = full daylight (smooth, from sun altitude). */
  daylight: number;
  weather: Weather;
  /** HUD accent colour (hex): warm orange by day, amber at night. */
  accent: string;
  /** Primary text colour for HUD panels (hex). */
  ink: string;
  /** Secondary / muted text colour (hex). */
  inkMuted: string;
  /** Panel background (rgba string, translucent; pair with backdrop-filter blur). */
  panel: string;
  /** Hairline panel border (rgba string). */
  panelBorder: string;
  /** Horizon / sky colours the HUD can echo in gradients (hex). */
  sky: string;
  horizon: string;
  /** Full palette (base-map internals; not a stable API). */
  palette: Palette;
}

const cache = { key: '', theme: null as Theme | null };

export function themeFor(date: Date = new Date(), weather: Weather = CLEAR): Theme {
  const key = `${Math.floor(date.getTime() / 30000)}|${JSON.stringify(weather)}`;
  if (cache.key === key && cache.theme) return cache.theme;
  const sun = sunPosition(date);
  // Quantise to 0.25° so the minute tick re-styles the map only when the light visibly changes.
  const alt = Math.round(sun.altitude * 4) / 4;
  const { palette: base, mode } = sunPalette(alt);
  const daylight = Math.max(0, Math.min(1, (alt + 8) / 16));
  const p = applyWeather(base, weather, daylight);
  const theme: Theme = {
    mode, isDark: mode === 'dusk' || mode === 'night', sun, daylight, weather,
    accent: p.accent, ink: p.ink, inkMuted: p.inkMuted, panel: p.panel, panelBorder: p.panelBorder,
    sky: p.sky, horizon: p.horizon, palette: p,
  };
  cache.key = key;
  cache.theme = theme;
  return theme;
}
