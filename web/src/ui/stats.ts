// Stat strip: big counters that roll smoothly to each new value.
import { h, reducedMotion, setText } from './dom.ts';
import { icon } from './icons.ts';
import type { LayerController } from '../core/types.ts';
import { hueOf, pinKey, pinned, onPinsChange, togglePin } from './layerinfo.ts';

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
      const k = Math.min(1, Math.max(0, (t - this.t0) / 1100)); // rAF timestamps can precede t0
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
  const m = /^\s*([+-]?[\d,]*\.?\d+)(\s*)(%|[a-zA-Z/°µ³]{1,6})?\s*$/.exec(v);
  if (!m) return null;
  const num = m[1].replace(/,/g, '');
  const suffix = m[3] ? (m[3] !== '%' && m[2] ? ' ' : '') + m[3] : '';
  return { value: parseFloat(num), suffix, decimals: num.includes('.') ? num.split('.')[1].length : 0 };
}

interface Pick { key: string; c: LayerController; label: string; value: number | string; pin: boolean }

/** The always-visible strip is about what moves: [layer, stat] in order. Weather lives in the brand card. */
const MOVING: [string, string][] = [['transit', 'Vehicles'], ['transit', 'On time'], ['bikes', 'Bikes'], ['aircraft', 'Airborne']];
/** Friendlier tile labels for some stats (pins keep the layer's own label as key). */
const TILE_LABEL: Record<string, string> = { 'aircraft:Airborne': 'Planes' };

/** Up to `max` tiles: pinned first, then the moving things (transit, bikes, planes when that layer is on). */
function choose(controllers: LayerController[], max: number): Pick[] {
  const out: Pick[] = [];
  const have = new Set<string>();
  const add = (c: LayerController, label: string, value: number | string, pin = false) => {
    const key = pinKey(c.id, label);
    if (out.length >= max || have.has(key)) return;
    have.add(key);
    out.push({ key, c, label: TILE_LABEL[key] ?? label, value, pin });
  };
  for (const k of pinned()) {
    const c = controllers.find((x) => k.startsWith(`${x.id}:`));
    const entry = c && Object.entries(c.meta().stats ?? {}).find(([l]) => pinKey(c.id, l) === k);
    if (c && entry) add(c, entry[0], entry[1], true);
  }
  for (const [id, label] of MOVING) {
    const c = controllers.find((x) => x.id === id);
    const v = c?.meta().stats?.[label];
    // Core layers keep their tile when switched off (dimmed); optional ones only show while on.
    if (c && v != null && (c.visible || id === 'transit' || id === 'bikes')) add(c, label, v);
  }
  return out;
}

export function createStats(controllers: LayerController[], max = 4) {
  const el = h('section', { class: 'lb-stats lb-glass', 'aria-label': 'Live figures' });
  const tiles = new Map<string, { tile: HTMLElement; counter: Counter }>();
  let order = '';

  const update = () => {
    const picks = choose(controllers, max);
    const seen = new Set<string>();
    for (const p of picks) {
      seen.add(p.key);
      let t = tiles.get(p.key);
      if (!t) {
        const counter = new Counter();
        const unpin = h('button', { class: 'lb-stat-unpin', type: 'button', 'aria-label': `Unpin ${p.label}`, title: 'Unpin', onclick: () => togglePin(p.key) }, icon('pin'));
        const tile = h('div', { class: 'lb-stat', title: p.c.label }, counter.el, h('span', { class: 'lb-stat-label', text: p.label }), unpin);
        t = { tile, counter };
        tiles.set(p.key, t);
      }
      t.tile.style.setProperty('--hue', hueOf(p.c));
      t.tile.classList.toggle('is-pinned', p.pin);
      t.tile.classList.toggle('is-off', !p.c.visible);
      t.counter.set(p.value);
    }
    for (const [k, t] of tiles) if (!seen.has(k)) { t.tile.remove(); tiles.delete(k); }
    const next = picks.map((p) => p.key).join('|');
    if (next !== order) { order = next; el.replaceChildren(...picks.map((p) => tiles.get(p.key)!.tile)); }
    el.hidden = picks.length === 0;
  };
  onPinsChange(update);
  update();
  return { el, update };
}
