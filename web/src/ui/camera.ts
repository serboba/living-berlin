// Camera: cinematic presets, fly-through (slow orbit), 2D/3D and north reset; plus the follow-cam loop.
import type maplibregl from 'maplibre-gl';
import { h, reducedMotion } from './dom.ts';
import type { CameraPreset } from './types.ts';

export const PRESETS: CameraPreset[] = [
  { key: '1', name: 'Overview', area: 'All of Berlin', center: [13.404, 52.507], zoom: 10.7, pitch: 42, bearing: -8 },
  { key: '2', name: 'Mitte', area: 'Unter den Linden', center: [13.3965, 52.5172], zoom: 14.3, pitch: 62, bearing: -22 },
  { key: '3', name: 'Alexanderplatz', area: 'Fernsehturm', center: [13.4094, 52.5208], zoom: 15.7, pitch: 70, bearing: 32 },
  { key: '4', name: 'Brandenburger Tor', area: 'Pariser Platz', center: [13.3777, 52.5163], zoom: 16.4, pitch: 68, bearing: 84 },
  { key: '5', name: 'Potsdamer Platz', area: 'Tiergarten', center: [13.3759, 52.5094], zoom: 16, pitch: 68, bearing: -38 },
  { key: '6', name: 'Oberbaumbrücke', area: 'Spree, Kreuzberg', center: [13.4456, 52.5018], zoom: 16.2, pitch: 66, bearing: 122 },
  { key: '7', name: 'Tempelhofer Feld', area: 'Neukölln', center: [13.4015, 52.4738], zoom: 14.1, pitch: 56, bearing: -12 },
  { key: '8', name: 'Westkreuz', area: 'Charlottenburg', center: [13.2836, 52.5011], zoom: 15.6, pitch: 64, bearing: 46 },
];

const TOUR_DEG_PER_S = 2.4;
const TOUR_RESUME_MS = 5000;

/** Camera controls (no chrome of their own: the rail's "More" menu shows them) plus the follow-cam loop.
 *  focusOffset: where the followed object should sit, in px from the canvas centre (e.g. above a bottom sheet). */
export function createCamera(map: maplibregl.Map, opts: { onFollowChange: (f: boolean) => void; focusOffset?: () => [number, number]; onPick?: () => void }) {
  const changeCbs: (() => void)[] = [];
  const changed = () => changeCbs.forEach((cb) => cb());

  // ---------- "Fly to" list ----------
  const list = h('ul', { class: 'lb-views-list', role: 'list' }, ...PRESETS.map((p) =>
    h('li', {}, h('button', { class: 'lb-view', type: 'button', 'data-key': p.key, onclick: () => { go(p); opts.onPick?.(); } },
      h('kbd', { text: p.key }), h('span', { class: 'lb-view-name', text: p.name }), h('span', { class: 'lb-view-area', text: p.area })))));
  list.addEventListener('keydown', (e) => {
    const btns = [...list.querySelectorAll<HTMLButtonElement>('button')];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
  });

  /** A compass needle that tracks bearing and pitch (several copies may be shown). */
  const needles: SVGSVGElement[] = [];
  const makeNeedle = () => {
    const tpl = document.createElement('template');
    tpl.innerHTML = '<svg class="lb-needle" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="1.2"/><path d="M12 3.6l3 8.4h-6z" class="n"/><path d="M12 20.4l3-8.4h-6z" class="s"/></svg>';
    const n = tpl.content.firstElementChild as SVGSVGElement;
    needles.push(n);
    sync();
    return n;
  };

  // ---------- state ----------
  let current: CameraPreset | null = null;
  let touring = false;
  let tourPausedUntil = 0;
  let flying = false;
  let lastPitch = 60;
  let follow: (() => [number, number] | null) | null = null;
  let followZoom = 0;
  let followStarted = 0;

  const setCurrent = (p: CameraPreset | null) => {
    current = p;
    list.querySelectorAll('button').forEach((b) => b.classList.toggle('is-current', b.dataset.key === p?.key));
  };

  function go(p: CameraPreset) {
    stopFollow();
    flying = true;
    map.flyTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, curve: 1.55, speed: 0.62, essential: false });
    map.once('moveend', () => { flying = false; setCurrent(p); });
    setCurrent(p);
  }

  /** Fly-through: a slow orbit around the current view (keyboard T). */
  const setTour = (on: boolean) => {
    touring = on;
    tourPausedUntil = 0;
    changed();
  };

  let wasFlat: boolean | null = null;
  function sync() {
    const flat = map.getPitch() < 5;
    const t = `rotateX(${Math.min(60, map.getPitch()) * 0.6}deg) rotate(${-map.getBearing()}deg)`;
    needles.forEach((n) => { n.style.transform = t; });
    if (flat !== wasFlat) { wasFlat = flat; changed(); }
  }
  const toggle2d = () => {
    const flat = map.getPitch() < 5;
    if (!flat) lastPitch = map.getPitch();
    map.easeTo({ pitch: flat ? Math.max(45, lastPitch) : 0, duration: 900 });
  };
  const resetNorth = () => { setTour(false); map.easeTo({ bearing: 0, duration: 800 }); };
  map.on('rotate', sync);
  map.on('pitch', sync);

  // ---------- user interaction ----------
  const userTouched = () => {
    if (touring) tourPausedUntil = performance.now() + TOUR_RESUME_MS;
  };
  map.on('movestart', (e: any) => { if (e.originalEvent) { userTouched(); if (!flying) setCurrent(null); } });
  map.on('dragstart', () => { if (follow) { stopFollow(); } });
  const canvas = map.getCanvasContainer();
  canvas.addEventListener('pointerdown', userTouched);
  canvas.addEventListener('wheel', userTouched, { passive: true });
  // The user zooming while following takes over the zoom level; the camera keeps tracking the centre.
  // Ignored for a moment after Follow is pressed: leftover scroll/trackpad inertia from zooming out still fires zoomstart
  // with an originalEvent, which used to cancel the zoom-in straight away (the camera tracked but stayed far out).
  map.on('zoomstart', (e: any) => { if (e.originalEvent && follow && performance.now() - followStarted > 1500) followZoom = NaN; });

  // ---------- follow ----------
  function startFollow(pos: () => [number, number] | null) {
    const p = pos();
    if (!p) return false;
    map.stop();
    follow = pos;
    followStarted = performance.now();
    followZoom = Math.max(map.getZoom(), 15.6);
    opts.onFollowChange(true);
    return true;
  }
  function stopFollow() {
    if (!follow) return;
    follow = null;
    opts.onFollowChange(false);
  }

  // One loop drives both follow (centre/zoom easing) and tour (bearing orbit).
  let last = performance.now();
  const loop = (t: number) => {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    const cam: { center?: [number, number]; zoom?: number; bearing?: number } = {};
    if (follow) {
      const target = follow();
      if (!target) stopFollow();
      else {
        const c = map.getCenter();
        const k = reducedMotion() ? 1 : 1 - Math.exp(-dt * 3.2);
        const [ox, oy] = opts.focusOffset?.() ?? [0, 0];
        // Where the centre must be for the target to sit at centre + offset (the offset keeps it out from under the
        // card). Measured on the ground around the screen centre and eased in lon/lat: steering by screen pixels blew
        // up near the horizon (one pixel = hundreds of metres at high pitch) and sent the camera off without end.
        let goal: [number, number] = target;
        if (ox || oy) {
          const cs = map.project(c);
          const a = map.unproject([cs.x - ox, cs.y - oy]);
          const dLng = a.lng - c.lng, dLat = a.lat - c.lat;
          if (Number.isFinite(dLng) && Number.isFinite(dLat) && Math.abs(dLng) < 0.2 && Math.abs(dLat) < 0.1) goal = [target[0] + dLng, target[1] + dLat];
        }
        if (Math.abs(goal[0] - c.lng) + Math.abs(goal[1] - c.lat) > 1e-7) cam.center = [c.lng + (goal[0] - c.lng) * k, c.lat + (goal[1] - c.lat) * k];
        const z = map.getZoom();
        if (!Number.isNaN(followZoom) && Math.abs(followZoom - z) > 0.01) cam.zoom = z + (followZoom - z) * k;
      }
    }
    if (touring && !flying && t > tourPausedUntil && !map.isMoving()) {
      cam.bearing = map.getBearing() + TOUR_DEG_PER_S * dt * (reducedMotion() ? 0.4 : 1);
    }
    if (cam.center || cam.zoom != null || cam.bearing != null) map.jumpTo(cam);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  return {
    /** The "Fly to" preset list (for the More menu). */
    viewsList: list,
    makeNeedle,
    go,
    goKey(key: string) { const p = PRESETS.find((x) => x.key === key); if (p) go(p); return !!p; },
    toggleFlythrough: () => setTour(!touring),
    isFlythrough: () => touring,
    toggle2d,
    isFlat: () => map.getPitch() < 5,
    resetNorth,
    /** Fly-through on/off or 2D/3D flipped. */
    onChange(cb: () => void) { changeCbs.push(cb); },
    startFollow,
    stopFollow,
    isFollowing: () => !!follow,
    /** Where a focused object should sit, in px from the canvas centre (see opts.focusOffset). */
    focusOffset: (): [number, number] => opts.focusOffset?.() ?? [0, 0],
    get current() { return current; },
  };
}
