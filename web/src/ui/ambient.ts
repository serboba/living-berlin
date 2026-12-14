// Ambient ("screensaver") mode, for a screen on a wall: the interface fades out and every ~25 s the camera picks
// something to watch: a moving U-Bahn, S-Bahn or tram to ride along with (the normal follow cam), a plane overhead,
// or a landmark in a slow orbit, with a small caption. Any key, click, tap or scroll ends it (M toggles it).
// Adapted from Living Boston web/src/ui/app.ts setAmbient()/cinematic() (MIT, © 2026 Living Boston contributors).
import type maplibregl from 'maplibre-gl';
import { h, reducedMotion } from './dom.ts';
import { PRESETS } from './camera.ts';
import type { createCamera } from './camera.ts';
import type { LayerController, Selection } from '../core/types.ts';
import './polish.css';

type Camera = ReturnType<typeof createCamera>;
type Pick = 'train' | 'plane' | 'landmark';

const SHOT_MS = 25_000;
const MID: [number, number] = [13.402, 52.515]; // Mitte: trains are picked near here
const KX = 67_800, KY = 111_320; // metres per degree at Berlin's latitude
const distM = (a: [number, number], b: [number, number]) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const MODE_LABEL: Record<string, string> = { ubahn: 'U-Bahn', sbahn: 'S-Bahn', tram: 'Tram' };

let active = false;
/** True while ambient mode runs (the URL-hash writer and others stay quiet). */
export const ambientActive = () => active;

export function createAmbient(opts: {
  map: maplibregl.Map;
  camera: Camera;
  controllers: LayerController[];
  /** Close panels and the info card before the show starts. */
  onStart: () => void;
  onChange?: (on: boolean) => void;
}) {
  const { map, camera, controllers } = opts;
  const kick = h('small'), title = h('b'), sub = h('span');
  const cap = h('p', { class: 'lb-ambient-cap', role: 'status', 'aria-live': 'polite' }, kick, title, sub);
  document.body.append(cap);

  let timer = 0, raf = 0, last = 0, shots = 0;
  let lastPick: Pick | null = null;
  let drift = 0; // bearing drift, degrees per second, applied while the camera is not flying
  let track: (() => [number, number] | null) | null = null; // soft centre tracking (planes)
  let captionSel: Selection | null = null;
  let token = 0; // invalidates pending callbacks of the previous shot
  let wentFullscreen = false;

  const say = (k: string, t: string, s: string) => {
    cap.classList.remove('is-on');
    window.setTimeout(() => {
      if (!active) return;
      kick.textContent = shots === 1 ? `${k} · any key or tap ends ambient mode` : k;
      title.textContent = t; sub.textContent = s; sub.hidden = !s;
      cap.classList.add('is-on');
    }, 700);
  };

  const ctl = (id: string) => controllers.find((c) => c.id === id && c.visible);

  function trains(): { key: string; mode: string; x: number; y: number }[] {
    const all = ((globalThis as any).__transit?.vehicles?.() ?? []) as { key: string; mode: string; x: number; y: number }[];
    const rail = all.filter((v) => (v.mode === 'ubahn' || v.mode === 'sbahn' || v.mode === 'tram') && Number.isFinite(v.x));
    const near = rail.filter((v) => distM([v.x, v.y], MID) < 7000);
    return near.length >= 3 ? near : rail;
  }
  function planes(): { hex: string; x: number; y: number; z: number }[] {
    const all = ((globalThis as any).__aircraft?.planes?.() ?? []) as { hex: string; x: number; y: number; z: number; ground: boolean }[];
    return all.filter((p) => !p.ground && p.z > 150 && p.z < 4500 && distM([p.x, p.y], MID) < 26_000);
  }

  function shot() {
    if (!active) return;
    const my = ++token;
    shots++;
    camera.stopFollow();
    track = null; drift = 0; captionSel = null;
    const R = Math.random;
    const transit = ctl('transit'), air = ctl('aircraft');
    const tr = transit?.selectionFor ? trains() : [], pl = air?.selectionFor ? planes() : [];
    const opts: [Pick, number][] = [['train', tr.length ? 3 : 0], ['plane', pl.length ? 2 : 0], ['landmark', 2]];
    const usable = opts.filter(([k, w]) => w > 0 && k !== lastPick);
    const pool = usable.length ? usable : opts.filter(([, w]) => w > 0);
    let r = R() * pool.reduce((s, [, w]) => s + w, 0), pick: Pick = 'landmark';
    for (const [k, w] of pool) { r -= w; if (r <= 0) { pick = k; break; } }
    lastPick = pick;
    const some = <T>(a: T[]) => a[Math.floor(R() * a.length)];
    const dur = reducedMotion() ? 0 : 5000;

    if (pick === 'train') {
      const v = some(tr);
      const sel = transit!.selectionFor!(v.key);
      const pos = sel?.position();
      if (sel && pos) {
        captionSel = sel;
        map.flyTo({ center: pos, zoom: 16.2 + R() * 0.6, pitch: 60 + R() * 8, bearing: R() * 360 - 180, duration: dur, essential: false });
        window.setTimeout(() => {
          if (!active || my !== token) return;
          if (camera.startFollow(() => sel.position())) drift = R() < 0.5 ? 2.2 : -2.2;
        }, dur + 150);
        say(`Riding along · ${MODE_LABEL[v.mode] ?? 'Train'}`, sel.title, sel.subtitle ?? '');
        return;
      }
    }
    if (pick === 'plane') {
      const p = some(pl);
      const sel = air!.selectionFor!(p.hex);
      if (sel && sel.position()) {
        captionSel = sel;
        const pos = sel.position()!;
        map.flyTo({ center: pos, zoom: Math.max(11.6, 13.6 - p.z / 1800), pitch: 52, bearing: R() * 360 - 180, duration: dur, essential: false });
        window.setTimeout(() => { if (active && my === token) { track = () => sel.position(); drift = R() < 0.5 ? 1.6 : -1.6; } }, dur + 150);
        say('Overhead · live ADS-B', sel.title, sel.subtitle ?? '');
        return;
      }
    }
    const v = some(PRESETS.slice(1)); // not the whole-city overview
    map.flyTo({ center: v.center, zoom: v.zoom, pitch: Math.min(72, v.pitch + 2), bearing: v.bearing + (R() - 0.5) * 40, duration: dur + 1500, essential: false });
    window.setTimeout(() => { if (active && my === token) drift = R() < 0.5 ? 3 : -3; }, dur + 1650);
    say('Landmark', v.name, v.area);
  }

  // one frame loop: slow orbit/drift and the soft plane tracking; the caption follows live values once a second
  let capT = 0;
  const loop = (t: number) => {
    if (!active) return;
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    const cam: { center?: [number, number]; bearing?: number } = {};
    if (track) {
      const p = track();
      if (!p) { track = null; window.clearTimeout(timer); timer = window.setTimeout(next, 1200); }
      else if (!map.isMoving()) {
        const c = map.getCenter(), k = 1 - Math.exp(-dt * 1.4);
        cam.center = [c.lng + (p[0] - c.lng) * k, c.lat + (p[1] - c.lat) * k];
      }
    }
    if (drift && !map.isMoving()) cam.bearing = map.getBearing() + drift * dt * (reducedMotion() ? 0.3 : 1);
    if (cam.center || cam.bearing != null) map.jumpTo(cam);
    if (captionSel && t - capT > 1000) {
      capT = t;
      if (!captionSel.position()) { captionSel = null; window.clearTimeout(timer); timer = window.setTimeout(next, 1200); }
      else { title.textContent = captionSel.title; const s = captionSel.subtitle ?? ''; sub.textContent = s; sub.hidden = !s; }
    }
    raf = requestAnimationFrame(loop);
  };
  const next = () => { shot(); window.clearTimeout(timer); timer = window.setTimeout(next, SHOT_MS + Math.random() * 6000); };

  // any input ends the show (M itself is the HUD's toggle; it calls stop())
  const onInput = (e: Event) => {
    if (e instanceof KeyboardEvent && (e.key === 'm' || e.key === 'M' || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key))) return;
    stop();
  };
  const INPUTS = ['pointerdown', 'wheel', 'keydown', 'touchstart'] as const;
  const onFs = () => { if (active && wentFullscreen && !document.fullscreenElement) stop(); };
  document.addEventListener('fullscreenchange', onFs);

  function start() {
    if (active) return;
    active = true;
    opts.onStart();
    if (camera.isFlythrough()) camera.toggleFlythrough();
    document.documentElement.classList.add('lb-ambient');
    shots = 0; lastPick = null;
    wentFullscreen = false;
    const fs = document.documentElement.requestFullscreen?.();
    fs?.then(() => { wentFullscreen = true; }).catch(() => { /* not allowed here: fine */ });
    // listen a moment later so the click/key that started the show doesn't end it
    window.setTimeout(() => { if (active) INPUTS.forEach((n) => window.addEventListener(n, onInput, { capture: true, passive: true })); }, 400);
    last = performance.now();
    raf = requestAnimationFrame(loop);
    next();
    opts.onChange?.(true);
  }
  function stop() {
    if (!active) return;
    active = false;
    token++;
    window.clearTimeout(timer); cancelAnimationFrame(raf);
    INPUTS.forEach((n) => window.removeEventListener(n, onInput, { capture: true }));
    camera.stopFollow();
    track = null; drift = 0; captionSel = null;
    map.stop();
    cap.classList.remove('is-on');
    document.documentElement.classList.remove('lb-ambient');
    if (wentFullscreen && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    wentFullscreen = false;
    opts.onChange?.(false);
  }

  return { start, stop, toggle: () => (active ? stop() : start()), isOn: () => active, el: cap };
}
