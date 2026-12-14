// Small pieces the HUD shares: DOM text patching, ages, line badges and delay labels (ported from the classic app's
// web/src/ui/dom.ts and search.ts, without MapLibre or deck.gl).
import { h } from '../../ui/dom.ts';
import { isReplacement, kindLabel, type Mode } from '../../../../../shared/transit.ts';
export { icon } from '../../../../../web/src/ui/icons.ts';

/** Replace text only when it changed (the HUD updates once a second; this keeps layout still). */
export function setText(el: Element | null | undefined, text: string): void { if (el && el.textContent !== text) el.textContent = text; }

/** "33 s", "3 min", "2 h", "4 d" */
export function shortAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
}
/** "updated 33 s ago" */
export function updatedAgo(ms: number | null | undefined, now = Date.now()): string {
  if (ms == null) return 'waiting for data';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 5 ? 'updated just now' : `updated ${shortAgo(ms, now)} ago`;
}
export const fmtN = (n: number) => n.toLocaleString('en-GB');
export const plural = (n: number, one: string, many: string) => `${fmtN(n)} ${n === 1 ? one : many}`;

const BERLIN = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hour12: false });
/** "14:05" in Berlin time. */
export const hhmm = (ms: number) => BERLIN.format(ms);

// ---------- line badges (BVG style) ----------
const lum = (c: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim()); if (!m) return 0.3; const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** A line's badge: U lines rounded rectangles, S lines pills, trams, buses and regional trains rectangles, in their colour. */
export function lineBadge(name: string, mode: Mode | string, color: string, size: 'sm' | 'md' | 'lg' = 'md'): HTMLElement {
  const repl = isReplacement(mode, name), c = /^#[0-9a-f]{6}$/i.test(color) ? color : '#777777';
  const el = h('span', { class: `lbh-lb lbh-lb--${size}${repl ? ' is-repl' : ''}`, 'data-mode': mode, title: `${MODE_NAME[mode as Mode] ? kindLabel(mode as Mode, name) : mode} ${name}` }, repl ? `SEV ${name}` : name);
  el.style.setProperty('--c', c); el.style.setProperty('--t', lum(c) > 0.42 ? '#14161c' : '#ffffff');
  return el;
}
export const MODE_NAME: Record<Mode, string> = { ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram', bus: 'Bus', rail: 'Regional', ferry: 'Ferry' };
/** Mode swatches for legends (the classic app's). */
export const MODE_SWATCH: Record<Mode, string> = { ubahn: '#2f6fd6', sbahn: '#2f9e4f', tram: '#d43c32', bus: '#9b3d8f', rail: '#e2001a', ferry: '#0a8fb0' };

/** Delay → text and a class for its colour. null delay: no live data for the trip. */
export function delayInfo(d: number | null | undefined, canceled = false): { text: string; cls: string } {
  if (canceled) return { text: 'cancelled', cls: 'is-bad' };
  if (d == null) return { text: 'timetable', cls: 'is-plan' };
  if (Math.abs(d) < 60) return { text: 'on time', cls: 'is-ok' };
  const m = Math.round(Math.abs(d) / 60);
  return d > 0 ? { text: `+${m} min`, cls: m >= 5 ? 'is-bad' : m >= 2 ? 'is-warn' : 'is-ok' } : { text: `${m} min early`, cls: 'is-early' };
}
export const chip = (text: string, cls: string) => h('span', { class: `lbh-chip ${cls}` }, text);

/** A row the engine's card styles (`.row`: a term and its value). */
export const row = (k: string, ...v: (Node | string | null)[]) => h('div', { class: 'row' }, h('dt', {}, k), h('dd', {}, ...v));
export const isCoarse = () => matchMedia('(pointer: coarse)').matches;
export const isPhone = () => matchMedia('(max-width: 760px)').matches;
