// Camera bar: cinematic presets, orbit tour, 2D/3D, zoom and compass; plus the follow-cam loop.
import type maplibregl from 'maplibre-gl';
import { h, reducedMotion, setText } from './dom.ts';
import { icon } from './icons.ts';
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

/** focusOffset: where the followed object should sit, in px from the canvas centre (e.g. above a bottom sheet). */
export function createCamera(map: maplibregl.Map, opts: { onFollowChange: (f: boolean) => void; focusOffset?: () => [number, number] }) {
  // ---------- views popover ----------
  const viewName = h('span', { class: 'lb-views-name', text: 'Views' });
  const viewsBtn = h('button', { class: 'lb-cbtn lb-cbtn--views', type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'lb-views', title: 'Camera views (1–8)' },
    icon('views'), viewName, icon('chevron', 'lb-ic lb-ic--chev'));
  const list = h('ul', { class: 'lb-views-list', role: 'list' }, ...PRESETS.map((p) =>
    h('li', {}, h('button', { class: 'lb-view', type: 'button', 'data-key': p.key, onclick: () => { go(p); closeViews(); } },
      h('kbd', { text: p.key }), h('span', { class: 'lb-view-name', text: p.name }), h('span', { class: 'lb-view-area', text: p.area })))));
  const views = h('div', { class: 'lb-views lb-glass', id: 'lb-views', hidden: true }, h('div', { class: 'lb-views-title', text: 'Fly to' }), list);
  const openViews = () => { views.hidden = false; viewsBtn.setAttribute('aria-expanded', 'true'); (list.querySelector('button.is-current') as HTMLElement ?? list.querySelector('button'))?.focus(); };
  const closeViews = (focus = false) => { if (views.hidden) return; views.hidden = true; viewsBtn.setAttribute('aria-expanded', 'false'); if (focus) viewsBtn.focus(); };
  viewsBtn.addEventListener('click', () => (views.hidden ? openViews() : closeViews()));
  list.addEventListener('keydown', (e) => {
    const btns = [...list.querySelectorAll<HTMLButtonElement>('button')];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!views.hidden && !views.contains(e.target as Node) && !viewsBtn.contains(e.target as Node)) closeViews(); });

  // ---------- buttons ----------
  const tourBtn = h('button', { class: 'lb-cbtn', type: 'button', 'aria-pressed': 'false', title: 'Orbit tour (T)' }, icon('orbit'), h('span', { class: 'lb-cbtn-label', text: 'Tour' }));
  const dimBtn = h('button', { class: 'lb-cbtn', type: 'button', title: 'Switch between 2D and 3D' }, icon('square'), h('span', { class: 'lb-cbtn-label', text: '2D' }));
  const zin = h('button', { class: 'lb-cbtn lb-cbtn--icon', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in' }, icon('plus'));
  const zout = h('button', { class: 'lb-cbtn lb-cbtn--icon', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out' }, icon('minus'));
  const tpl = document.createElement('template');
  tpl.innerHTML = '<svg class="lb-needle" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="1.2"/><path d="M12 3.6l3 8.4h-6z" class="n"/><path d="M12 20.4l3-8.4h-6z" class="s"/></svg>';
  const needle = tpl.content.firstElementChild as SVGSVGElement;
  const compass = h('button', { class: 'lb-cbtn lb-cbtn--icon lb-compass', type: 'button', 'aria-label': 'Reset bearing to north', title: 'Reset north' }, needle);

  const el = h('div', { class: 'lb-camera' },
    views,
    h('div', { class: 'lb-camera-bar lb-glass', role: 'toolbar', 'aria-label': 'Camera' },
      viewsBtn, h('span', { class: 'lb-sep' }), tourBtn, dimBtn, h('span', { class: 'lb-sep' }), zout, zin, compass),
  );

  // ---------- state ----------
  let current: CameraPreset | null = null;
  let touring = false;
  let tourPausedUntil = 0;
  let flying = false;
  let lastPitch = 60;
  let follow: (() => [number, number] | null) | null = null;
  let followZoom = 0;

  const setCurrent = (p: CameraPreset | null) => {
    current = p;
    setText(viewName, p ? p.name : 'Views');
    list.querySelectorAll('button').forEach((b) => b.classList.toggle('is-current', b.dataset.key === p?.key));
  };

  function go(p: CameraPreset) {
    stopFollow();
    flying = true;
    map.flyTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, curve: 1.55, speed: 0.62, essential: false });
    map.once('moveend', () => { flying = false; setCurrent(p); });
    setCurrent(p);
  }

  const setTour = (on: boolean) => {
    touring = on;
    tourBtn.setAttribute('aria-pressed', String(on));
    tourBtn.classList.toggle('is-on', on);
    tourPausedUntil = 0;
  };
  tourBtn.addEventListener('click', () => setTour(!touring));

  const sync2d = () => {
    const flat = map.getPitch() < 5;
    dimBtn.replaceChildren(icon(flat ? 'cube' : 'square'), h('span', { class: 'lb-cbtn-label', text: flat ? '3D' : '2D' }));
    dimBtn.setAttribute('aria-label', flat ? 'Tilt to 3D view' : 'Flatten to 2D view');
    needle.style.transform = `rotateX(${Math.min(60, map.getPitch()) * 0.6}deg) rotate(${-map.getBearing()}deg)`;
  };
  dimBtn.addEventListener('click', () => {
    const flat = map.getPitch() < 5;
    if (!flat) lastPitch = map.getPitch();
    map.easeTo({ pitch: flat ? Math.max(45, lastPitch) : 0, duration: 900 });
  });
  zin.addEventListener('click', () => map.zoomIn({ duration: 400 }));
  zout.addEventListener('click', () => map.zoomOut({ duration: 400 }));
  compass.addEventListener('click', () => { setTour(false); map.easeTo({ bearing: 0, duration: 800 }); });
  map.on('rotate', sync2d);
  map.on('pitch', sync2d);
  sync2d();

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
  map.on('zoomstart', (e: any) => { if (e.originalEvent && follow) followZoom = NaN; });

  // ---------- follow ----------
  function startFollow(pos: () => [number, number] | null) {
    const p = pos();
    if (!p) return false;
    map.stop();
    follow = pos;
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
        if (ox || oy) {
          // Ease the target's screen position towards centre + offset (keeps it out from under the card).
          const v = map.project(target);
          const cs = map.project(c);
          const dx = v.x - (cs.x + ox), dy = v.y - (cs.y + oy);
          if (Math.abs(dx) + Math.abs(dy) > 0.5) { const n = map.unproject([cs.x + dx * k, cs.y + dy * k]); cam.center = [n.lng, n.lat]; }
        } else if (Math.abs(target[0] - c.lng) + Math.abs(target[1] - c.lat) > 1e-7) cam.center = [c.lng + (target[0] - c.lng) * k, c.lat + (target[1] - c.lat) * k];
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
    el,
    go,
    goKey(key: string) { const p = PRESETS.find((x) => x.key === key); if (p) go(p); return !!p; },
    toggleTour: () => setTour(!touring),
    startFollow,
    stopFollow,
    isFollowing: () => !!follow,
    closeViews,
    viewsOpen: () => !views.hidden,
    get current() { return current; },
  };
}
