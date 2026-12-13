// Per-layer presentation: hue, dock group, stat pins.
import type { LayerController } from '../core/types.ts';

export type Group = 'Move' | 'City' | 'Nature' | 'Sky';
export const GROUPS: Group[] = ['Move', 'City', 'Nature', 'Sky'];

const CORE_HUE: Record<string, string> = { transit: '#7ea6ff', bikes: '#5fe0b3', radar: '#9fd0ff', atmosphere: '#b8c6ff' };
const CORE_GROUP: Record<string, Group> = { transit: 'Move', bikes: 'Move', radar: 'Sky', atmosphere: 'Sky' };
// Deterministic fallback palette: mid-lightness, distinct hues that read on dark glass.
const PALETTE = ['#ff9f6e', '#f2c94c', '#9be15d', '#4fd1c5', '#63b3ff', '#a78bfa', '#f687b3', '#fc8181', '#68d391', '#f6ad55', '#76e4f7', '#d6bcfa'];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function hueOf(c: LayerController): string {
  return c.color ?? CORE_HUE[c.id] ?? PALETTE[hash(c.id) % PALETTE.length];
}

export function groupOf(c: LayerController): Group {
  return c.group ?? CORE_GROUP[c.id] ?? 'City';
}

// ---------- pinned stat tiles (persisted) ----------
const PIN_KEY = 'lb-hud-pins';
const pinSubs = new Set<() => void>();
let pins: string[] = (() => {
  try { const v = JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
})();

export const pinKey = (layerId: string, label: string) => `${layerId}:${label}`;
export const pinned = (): readonly string[] => pins;
export const isPinned = (k: string) => pins.includes(k);
export function togglePin(k: string, max = 5): void {
  pins = isPinned(k) ? pins.filter((x) => x !== k) : [...pins, k].slice(-max);
  try { localStorage.setItem(PIN_KEY, JSON.stringify(pins)); } catch { /* private mode */ }
  pinSubs.forEach((cb) => cb());
}
export function onPinsChange(cb: () => void): void { pinSubs.add(cb); }
