import type { Engine } from '../engine/engine.ts';
import { h } from './dom.ts';

/** The building whose panel carries the display options control, as the SHA-256 of its id. */
const AT = '584997619da0929759304de3ebf02ad5196dd67d71cfc6d23e1884998e7e7dcd';
/** The line the panel prints when the wireframe mode comes on, stored against a second digest of the same id. */
const LINE = [74, 33, 100, 245, 230, 242, 239, 127, 32, 18, 199, 135, 51, 196, 210];
const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** A switch between display modes, offered in the details panel, and what the panel does when the mode changes. */
export class DisplayOptions {
  private last: [string, boolean] = ['', false]; private run = 0; private timer = 0; private skip: (() => void) | null = null; private down: ((e: Event) => void) | null = null; private watch: MutationObserver | null = null; private shown = false;
  constructor(private en: Engine, private panel: HTMLElement) {
    en.onMode.push((m) => { const c = document.body.classList; c.toggle('rm-overlay', m.overlay); c.toggle('rm-mono', m.mono); if (m.id === 'default') this.reset(); });
  }
  /** Call once a building's panel is on screen. The check runs afterwards, so opening the panel never waits on it. */
  offer(id: string | undefined, current: () => boolean) { if (id && globalThis.crypto?.subtle) setTimeout(() => void this.check(id, current), 0); }
  private async check(id: string, current: () => boolean) {
    try {
      if (this.last[0] !== id) this.last = [id, hex(await digest(id)) === AT];
      if (!this.last[1] || !current() || this.panel.querySelector('.pm')) return;
      this.panel.append(h('button', { class: 'pm', type: 'button', 'aria-label': 'Display options', onclick: () => void this.flip(id) }, String.fromCodePoint(0x1f407)));
    } catch { /* no control, nothing else changes */ }
  }
  private async flip(id: string) {
    try { const on = this.en.mode !== 'wireframe', m = this.en.setMode(on ? 'wireframe' : 'default'); if (on && m.id === 'wireframe') await this.print(id); }
    catch (e) { console.warn('display options:', e); this.en.setMode('default'); }
  }
  /** Escape: finish printing first, then leave the mode. True if the key was used. */
  back(): boolean { if (this.skip) { this.skip(); return true; } if (this.en.mode !== 'default') { this.en.setMode('default'); return true; } return false; }
  /** The panel was redrawn or the mode ended: drop the printed line and show the panel as usual. */
  private reset() { if (!this.shown) return; this.shown = false; this.run++; clearTimeout(this.timer); this.unhook(); this.watch?.disconnect(); this.watch = null; this.panel.classList.remove('typing', 'typed'); this.panel.querySelector('.tl')?.remove(); }
  private unhook() { if (this.down) removeEventListener('pointerdown', this.down, true); this.down = this.skip = null; }
  /** Clear the panel, print the line a character at a time, then let the usual content back in under it. */
  private async print(id: string) {
    this.reset(); const key = await digest('note:' + id), text = new TextDecoder().decode(new Uint8Array(LINE.map((b, i) => b ^ key[i])));
    if (this.en.mode !== 'wireframe') return; const run = ++this.run, p = this.panel, out = h('span'), line = h('p', { class: 'tl' }, out, h('i'));
    (p.querySelector('.x') ?? p.firstElementChild)?.after(line); p.classList.add('typing'); this.shown = true; let i = 0;
    // the panel is redrawn whenever the selection changes; once the line is gone, so is this state
    this.watch = new MutationObserver(() => { if (!line.isConnected) this.reset(); }); this.watch.observe(p, { childList: true });
    const finish = (pause: number) => {
      if (run !== this.run) return; this.unhook(); clearTimeout(this.timer); out.textContent = text;
      this.timer = window.setTimeout(() => { if (run === this.run) { p.classList.remove('typing'); p.classList.add('typed'); } }, pause);
    };
    const step = () => { if (run !== this.run) return; out.textContent = text.slice(0, ++i); if (i >= text.length) finish(900); else this.timer = window.setTimeout(step, 80 + Math.random() * 40); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish(250);
    // a press anywhere finishes the line at once; that press is spent on skipping, so it does not also select or deselect on the map
    const eat = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    this.skip = () => finish(150); this.down = (e) => { if (!(e.target as Element)?.closest?.('.x')) { addEventListener('click', eat, { capture: true, once: true }); setTimeout(() => removeEventListener('click', eat, true), 700); } finish(150); };
    addEventListener('pointerdown', this.down, true); this.timer = window.setTimeout(step, 500);
  }
}
