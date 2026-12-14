// Camera: cinematic presets, fly-through (slow orbit), 2D/3D and north reset; plus the follow-cam loop.
import type maplibregl from 'maplibre-gl';
import { h, reducedMotion } from './dom.ts';
import type { CameraPreset } from './types.ts';
import { airMinMpp, followBearing, followPitch, frameVehicle, freeArea, liftPx, mppForZoom, nearAngle, zoomForMpp, type FollowTarget, type Inset } from '../../../shared/follow-framing.ts';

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
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Camera controls (no chrome of their own: the rail's "More" menu shows them) plus the follow-cam loop.
 *  focusOffset: where the followed object should sit, in px from the canvas centre (e.g. above a bottom sheet). */
export function createCamera(map: maplibregl.Map, opts: { onFollowChange: (f: boolean) => void; focusOffset?: () => [number, number]; freeInset?: () => Partial<Inset>; onPick?: () => void }) {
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
  let followInfo: (() => FollowTarget | null) | null = null;
  let followZoom = 0;
  let followStarted = 0;
  /** The eased move into the Follow framing (from wherever the camera was), then plain tracking. */
  let intro: { from: { lng: number; lat: number; zoom: number; pitch: number; bearing: number }; to: { zoom: number; pitch: number; bearing: number }; t: number; T: number } | null = null;
  /** Zoom range the visitor may use while following (applied as the map's min/max zoom once the camera is inside it). */
  let followRange: [number, number] | null = null;
  let savedZoomLimits: [number, number] | null = null;
  /** Bearing kept relative to the direction of travel; the visitor turning the camera sets a new angle. */
  let followRel: number | null = null;
  let turnedAt = 0;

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
  map.on('rotatestart', (e: any) => { if (e.originalEvent && follow) { turnedAt = performance.now(); intro = null; } });
  map.on('rotate', (e: any) => { if (e.originalEvent && follow) turnedAt = performance.now(); });
  map.on('pitchstart', (e: any) => { if (e.originalEvent && follow) intro = null; });
  const canvas = map.getCanvasContainer();
  canvas.addEventListener('pointerdown', userTouched);
  canvas.addEventListener('wheel', userTouched, { passive: true });
  // The user zooming while following takes over the zoom level; the camera keeps tracking the centre.
  // Ignored for a moment after Follow is pressed: leftover scroll/trackpad inertia from zooming out still fires zoomstart
  // with an originalEvent, which used to cancel the zoom-in straight away (the camera tracked but stayed far out).
  // While following, the zoom stays the visitor's within the framing's range (see applyRange); zooming during the move
  // into the framing ends the move where it is.
  map.on('zoomstart', (e: any) => { if (e.originalEvent && follow && performance.now() - followStarted > 1500) { followZoom = NaN; intro = null; } });

  // ---------- follow ----------
  const canvasEl = map.getCanvas();
  const fov = () => (typeof map.getVerticalFieldOfView === 'function' ? map.getVerticalFieldOfView() : 36.87);
  /** Px of the canvas the card covers, from where the HUD wants the followed thing (the middle of the free area). */
  const insetOf = ([ox, oy]: [number, number]) => ({ left: Math.max(0, 2 * ox), right: Math.max(0, -2 * ox), top: Math.max(0, 2 * oy), bottom: Math.max(0, -2 * oy) });
  const followInset = () => opts.freeInset?.() ?? insetOf(opts.focusOffset?.() ?? [0, 0]);
  /** Where a framed vehicle sits: the middle of the free map area, re-measured a few times a second. */
  let frameOff: [number, number] = [0, 0], frameOffT = -1e9;
  const frameOffset = (now: number): [number, number] => {
    if (now - frameOffT > 250) { frameOffT = now; frameOff = freeArea(canvasEl.clientWidth || innerWidth, canvasEl.clientHeight || innerHeight, followInset()).offset; }
    return frameOff;
  };
  /** Target zoom, pitch and bearing for following `info` (shared/follow-framing.ts), and the zoom range around it. */
  function framing(info: FollowTarget, lat: number) {
    const W = canvasEl.clientWidth || innerWidth, H = canvasEl.clientHeight || innerHeight, air = !!info.air;
    const pitch = followPitch(map.getPitch(), air);
    const fr = frameVehicle({ lengthM: info.lengthM, viewW: W, viewH: H, inset: followInset(), pitchDeg: pitch, air });
    // an aircraft hundreds of metres up: the camera stays well above it
    const minAir = air ? airMinMpp(info.altM ?? 0, H, pitch, fov()) : 0;
    const mpp = Math.max(fr.mpp, minAir), near = Math.max(fr.range[0], minAir), far = Math.max(fr.range[1], mpp * 2);
    const bearing = info.heading != null && Number.isFinite(info.heading) ? followBearing(map.getBearing(), info.heading) : map.getBearing();
    return { zoom: zoomForMpp(mpp, lat), pitch, bearing, range: [zoomForMpp(far, lat), zoomForMpp(near, lat)] as [number, number] };
  }
  function applyRange() {
    if (!followRange || savedZoomLimits) return;
    const z = map.getZoom();
    if (z < followRange[0] - 0.01 || z > followRange[1] + 0.01) return; // only once inside: setting it outside would jump
    savedZoomLimits = [map.getMinZoom(), map.getMaxZoom()];
    map.setMinZoom(Math.max(savedZoomLimits[0], followRange[0]));
    map.setMaxZoom(Math.min(savedZoomLimits[1], followRange[1]));
  }
  function releaseRange() {
    followRange = null;
    if (!savedZoomLimits) return;
    const [lo, hi] = savedZoomLimits;
    savedZoomLimits = null;
    map.setMinZoom(lo);
    map.setMaxZoom(hi);
  }

  /** Follow a moving thing. With `info` (its length, heading, height), the camera eases into a view that shows all of it
   *  at about a third of the free map width, three-quarters from behind at a pleasant pitch, from however close or far
   *  it was; then tracks it, keeping the visitor's own zoom (within limits) and turning. */
  function startFollow(pos: () => [number, number] | null, info?: () => FollowTarget | null) {
    const p = pos();
    if (!p) return false;
    map.stop();
    releaseRange();
    follow = pos;
    followInfo = info ?? null;
    followStarted = performance.now();
    followRel = null;
    turnedAt = 0;
    intro = null;
    const fi = info?.();
    if (fi) {
      const f = framing(fi, p[1]);
      const c = map.getCenter(), from = { lng: c.lng, lat: c.lat, zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
      const to = { zoom: f.zoom, pitch: f.pitch, bearing: nearAngle(f.bearing, from.bearing) };
      const pf = map.project(p), cs = map.project(c), px = Math.hypot(pf.x - cs.x, pf.y - cs.y) * mppForZoom(from.zoom, c.lat);
      const T = reducedMotion() ? 0 : Math.min(3.2, Math.max(1.1, 1 + Math.log10(1 + px / 400) * 0.8 + Math.abs(to.zoom - from.zoom) * 0.16));
      intro = { from, to, t: 0, T };
      followZoom = f.zoom;
      followRange = f.range;
    } else {
      followZoom = Math.max(map.getZoom(), 15.6);
    }
    opts.onFollowChange(true);
    return true;
  }
  function stopFollow() {
    if (!follow) return;
    follow = null;
    followInfo = null;
    intro = null;
    releaseRange();
    opts.onFollowChange(false);
  }

  // One loop drives both follow (centre/zoom easing) and tour (bearing orbit).
  let last = performance.now();
  const loop = (t: number) => {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    const cam: { center?: [number, number]; zoom?: number; bearing?: number; pitch?: number } = {};
    if (follow) {
      const target = follow();
      if (!target) stopFollow();
      else {
        const c = map.getCenter();
        const k = reducedMotion() ? 1 : 1 - Math.exp(-dt * 3.2);
        const info = followInfo?.() ?? null;
        let [ox, oy] = info ? frameOffset(t) : opts.focusOffset?.() ?? [0, 0];
        // an aircraft is drawn high above the point it reports: keep the aircraft, not the ground under it, in frame
        if (info?.altM) oy += liftPx(info.altM, mppForZoom(map.getZoom(), c.lat), map.getPitch(), canvasEl.clientHeight || innerHeight, fov());
        // Where the centre must be for the target to sit at centre + offset (the offset keeps it out from under the
        // card). Measured on the ground around the screen centre and eased in lon/lat: steering by screen pixels blew
        // up near the horizon (one pixel = hundreds of metres at high pitch) and sent the camera off without end.
        let goal: [number, number] = target;
        if (ox || oy) {
          const cs = map.project(c);
          const a = map.unproject([cs.x - ox, cs.y - oy]);
          // during the move in, scaled to the zoom it ends at: measured far out, the card's px would be kilometres
          const sc = intro ? 2 ** (map.getZoom() - intro.to.zoom) : 1;
          const dLng = (a.lng - c.lng) * sc, dLat = (a.lat - c.lat) * sc;
          if (Number.isFinite(dLng) && Number.isFinite(dLat) && Math.abs(dLng) < 0.2 && Math.abs(dLat) < 0.1) goal = [target[0] + dLng, target[1] + dLat];
        }
        if (intro) {
          // the move into the framing: eased from where the camera was to wherever the vehicle is now
          const it = intro;
          it.t = it.T > 0 ? Math.min(1, it.t + dt / it.T) : 1;
          const e = ease(it.t), L = (a: number, b: number) => a + (b - a) * e;
          cam.center = [L(it.from.lng, goal[0]), L(it.from.lat, goal[1])];
          cam.zoom = L(it.from.zoom, it.to.zoom);
          cam.pitch = L(it.from.pitch, it.to.pitch);
          cam.bearing = L(it.from.bearing, it.to.bearing);
          if (it.t >= 1) intro = null;
        } else {
          if (Math.abs(goal[0] - c.lng) + Math.abs(goal[1] - c.lat) > 1e-7) cam.center = [c.lng + (goal[0] - c.lng) * k, c.lat + (goal[1] - c.lat) * k];
          const z = map.getZoom();
          // zoomed past the range during the move in: ease back to its edge, then the range holds
          if (Number.isNaN(followZoom) && followRange && !savedZoomLimits && !map.isZooming() && (z < followRange[0] || z > followRange[1])) followZoom = Math.min(followRange[1], Math.max(followRange[0], z));
          if (!Number.isNaN(followZoom) && Math.abs(followZoom - z) > 0.01) cam.zoom = z + (followZoom - z) * k;
          applyRange();
          // keep the bearing relative to the direction of travel (a turning train stays seen from behind and the side);
          // while the visitor turns the camera, their angle becomes the one kept
          const hd = info?.heading;
          if (hd != null && Number.isFinite(hd) && !touring) {
            const b = map.getBearing();
            const want = followRel === null ? b : nearAngle(hd + followRel, b);
            // more than 120 degrees at once is a reversal at a terminus or a new track match, not a turn: keep the view
            if (followRel === null || t - turnedAt < 900 || map.isRotating() || Math.abs(want - b) > 120) followRel = nearAngle(b - hd, 0);
            else if (Math.abs(want - b) > 0.05) cam.bearing = b + (want - b) * (1 - Math.exp(-dt * 0.5));
          }
        }
      }
    }
    if (touring && !flying && t > tourPausedUntil && !map.isMoving()) {
      cam.bearing = map.getBearing() + TOUR_DEG_PER_S * dt * (reducedMotion() ? 0.4 : 1);
    }
    if (cam.center || cam.zoom != null || cam.bearing != null || cam.pitch != null) map.jumpTo(cam);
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
