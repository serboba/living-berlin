// Stat strip: big counters that roll smoothly to each new value.
import { h, reducedMotion, setText } from './dom.ts';
import type { LayerController } from '../core/types.ts';

export const LAYER_HUE: Record<string, string> = { transit: '#7ea6ff', bikes: '#5fe0b3', radar: '#9fd0ff' };

class Counter {
  readonly el = h('span', { class: 'lb-stat-num' });
  private shown = NaN;
  private from = 0;
  private to = 0;
  private t0 = 0;
  private raf = 0;
  private decimals = 0;
  private suffix = '';
  private text: string | null = null;

  set(v: number | string): void {
    const parsed = parseStat(v);
    if (!parsed) { // free text, e.g. "Light rain"
      if (this.text !== String(v)) { this.text = String(v); this.el.classList.add('is-text'); setText(this.el, this.text); this.shown = NaN; }
      return;
    }
    this.el.classList.remove('is-text');
    this.text = null;
    this.suffix = parsed.suffix;
    this.decimals = parsed.decimals;
    if (parsed.value === this.to && !Number.isNaN(this.shown)) { this.paint(); return; }
    if (Number.isNaN(this.shown) || reducedMotion()) { this.shown = this.to = parsed.value; this.paint(); return; }
    this.from = this.shown;
    this.to = parsed.value;
    this.t0 = performance.now();
    this.el.classList.toggle('is-up', this.to > this.from);
    this.el.classList.toggle('is-down', this.to < this.from);
    cancelAnimationFrame(this.raf);
    const step = (t: number) => {
      const k = Math.min(1, (t - this.t0) / 1100);
      const e = 1 - Math.pow(1 - k, 4);
      this.shown = this.from + (this.to - this.from) * e;
      this.paint();
      if (k < 1) this.raf = requestAnimationFrame(step);
      else this.el.classList.remove('is-up', 'is-down');
    };
    this.raf = requestAnimationFrame(step);
  }

  private paint(): void {
    const n = this.decimals ? this.shown.toFixed(this.decimals) : Math.round(this.shown).toLocaleString('en-US');
    setText(this.el, n + this.suffix);
  }
}

function parseStat(v: number | string): { value: number; suffix: string; decimals: number } | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v, suffix: '', decimals: Number.isInteger(v) ? 0 : 1 } : null;
  const m = /^\s*([+-]?[\d,]*\.?\d+)\s*(%|\s?[a-zA-Z/°]{1,6})?\s*$/.exec(v);
  if (!m) return null;
  const num = m[1].replace(/,/g, '');
  return { value: parseFloat(num), suffix: m[2] ?? '', decimals: num.includes('.') ? num.split('.')[1].length : 0 };
}

export function createStats(controllers: LayerController[], max = 5) {
  const el = h('section', { class: 'lb-stats lb-glass', 'aria-label': 'Live figures' });
  const tiles = new Map<string, { tile: HTMLElement; counter: Counter; label: HTMLElement }>();

  const update = () => {
    const seen = new Set<string>();
    let n = 0;
    for (const c of controllers) {
      const stats = c.meta().stats ?? {};
      for (const [label, value] of Object.entries(stats)) {
        if (n >= max) break;
        const key = `${c.id}:${label}`;
        seen.add(key);
        n++;
        let t = tiles.get(key);
        if (!t) {
          const counter = new Counter();
          const lab = h('span', { class: 'lb-stat-label', text: label });
          const tile = h('div', { class: 'lb-stat', style: `--hue:${LAYER_HUE[c.id] ?? '#fff'}`, title: c.label }, counter.el, lab);
          t = { tile, counter, label: lab };
          tiles.set(key, t);
          el.append(tile);
        }
        t.counter.set(value);
        t.tile.classList.toggle('is-off', !c.visible);
      }
    }
    for (const [k, t] of tiles) if (!seen.has(k)) { t.tile.remove(); tiles.delete(k); }
    el.hidden = tiles.size === 0;
  };
  update();
  return { el, update };
}
