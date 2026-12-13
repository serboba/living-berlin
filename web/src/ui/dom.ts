// Tiny DOM helpers for the HUD. Feed data always goes in through text children / textContent, never markup.

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((ev: any) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c == null || c === false) continue;
    el.append(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

/** Replace text only when it changed (avoids layout churn in 1 Hz updates). */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const BERLIN_TZ = 'Europe/Berlin';
const fmtHM = new Intl.DateTimeFormat('en-GB', { timeZone: BERLIN_TZ, hour: '2-digit', minute: '2-digit', hour12: false });
export const hhmm = (d: Date | number): string => fmtHM.format(d);

export function ago(ms: number | null, now = Date.now()): string {
  if (ms == null) return 'waiting for data';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return 'updated just now';
  if (s < 60) return `updated ${s} s ago`;
  if (s < 3600) return `updated ${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `updated ${Math.round(s / 3600)} h ago`;
  return `updated ${Math.round(s / 86400)} days ago`;
}
