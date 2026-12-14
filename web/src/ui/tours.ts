// Guided tours and viewpoints panel. Opened from the rail's More menu ("Tours & viewpoints") or by tapping a viewpoint
// marker (layers/feeds/viewpoints.ts sends 'lb:viewpoint'). A panel at the bottom left on desktop, a compact bottom
// sheet on phones that leaves the map above it visible.
//  - Tour stop: a cinematic flight to a per-stop shot, then a slow orbit while you read; the Wikipedia lead and page
//    image (served by /api/feeds/wikipedia-tours, never fetched from Wikipedia by the browser); how to get to the next
//    stop by public transport (nearest stations, a direct line, its next departure from the transit worker).
//  - Viewpoint: sunset / golden hour / sunrise from the real sun position, indicative hours, "Look from here".
import './tours.css';
import { PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import { h, setText, reducedMotion } from './dom.ts';
import { icon } from './icons.ts';
import { lineBadge } from './search.ts';
import { transitApi } from '../transit/client.ts';
import { getJSON } from '../core/types.ts';
import { distM } from '../../../shared/geo.ts';
import {
  TOURS, VIEWPOINTS, shortBlurb, sunStatus, rankRides, directionFor, nextDeparture, walkMin,
  type Tour, type TourStop, type Viewpoint, type TourWikiData, type WikiPage, type Ride,
} from './tour-data.ts';
import type { Departure } from '../../../shared/transit-search.ts';
import type { createCamera } from './camera.ts';
import type { LayerController } from '../core/types.ts';
import { focus } from '../core/focus.ts';

type Camera = ReturnType<typeof createCamera>;

export interface ToursOptions {
  map: maplibregl.Map;
  camera: Camera;
  /** The map layers; a tour with `layer` (the Wall tour) switches that one on while it runs. */
  controllers?: LayerController[];
  /** Close the other panels and the info card (called when the tours panel opens). */
  closeOthers: () => void;
}

const isPhone = () => window.matchMedia('(max-width: 699px)').matches;
const isShortLandscape = () => window.matchMedia('(max-height: 500px) and (orientation: landscape)').matches;
const ORBIT_DEG_PER_S = 1.6;
const AUTO_DWELL_MS = 28_000;
const IDLE_AFTER_TOUCH_MS = 6000;
const WIKI_URL = '/api/feeds/wikipedia-tours';

/** replaceChildren() takes no nulls. */
const kids = (...xs: (Node | null)[]): Node[] => xs.filter((x): x is Node => !!x);
const hexRGB = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
const km = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const tourLength = (t: Tour) => t.stops.slice(1).reduce((s, b, i) => s + distM(t.stops[i].lon, t.stops[i].lat, b.lon, b.lat), 0);

type View = { kind: 'list' } | { kind: 'stop'; tour: Tour; i: number } | { kind: 'viewpoint'; vp: Viewpoint; looking: boolean };

export function createTours(opts: ToursOptions) {
  const { map, camera } = opts;

  // ---------- Wikipedia text (one request, cached for the session) ----------
  let wiki: TourWikiData | null = null;
  let wikiReq: Promise<void> | null = null;
  const loadWiki = () => (wikiReq ??= getJSON<{ data: TourWikiData | null }>(WIKI_URL)
    .then((r) => { wiki = r.data; if (!wiki) wikiReq = null; })
    .catch(() => { wikiReq = null; }));
  const page = (k: string | null): WikiPage | null => (k && wiki?.pages[k]) || null;

  // ---------- shell ----------
  const grab = h('button', { class: 'lb-gt-grab', type: 'button', 'aria-label': 'Show more or less' });
  const kicker = h('div', { class: 'lb-gt-kicker' });
  const closeBtn = h('button', { class: 'lb-iconbtn lb-gt-close', type: 'button', 'aria-label': 'Close tours (Esc)', title: 'Close (Esc)' }, icon('close'));
  const backBtn = h('button', { class: 'lb-iconbtn lb-gt-back', type: 'button', 'aria-label': 'All tours', title: 'All tours and viewpoints' }, icon('back'));
  const head = h('header', { class: 'lb-gt-head' }, backBtn, kicker, closeBtn);
  const body = h('div', { class: 'lb-gt-body' });
  const foot = h('footer', { class: 'lb-gt-foot' });
  const el = h('aside', { class: 'lb-gt lb-glass', role: 'dialog', 'aria-label': 'Tours and viewpoints', hidden: true }, grab, head, body, foot);

  let view: View = { kind: 'list' };
  /** The tour in progress (kept while the panel is closed, so the menu entry can resume it). */
  let active: { tour: Tour; i: number } | null = null;
  let open = false;
  let auto = false;
  let autoAt = 0; // when the auto-advance fires (performance.now), 0 = not scheduled
  let flying = false;
  let orbiting = false;
  let touchedAt = -1e9;
  let renderSeq = 0;
  let tick = 0;

  // ---------- the tour's own layer (Berlin Wall) ----------
  /** The layer we switched on for the running tour (switched off again when the tour ends, unless the user kept it). */
  let ownLayer: LayerController | null = null;
  const tourLayer = (tour: Tour | null) => {
    const want = tour?.layer ? opts.controllers?.find((c) => c.id === tour.layer) ?? null : null;
    if (ownLayer && ownLayer !== want) { if (ownLayer.visible) ownLayer.setVisible(false); ownLayer = null; }
    if (want && !want.visible) {
      if (focus.get() !== 'all') focus.set('all'); // a focus view would hide it again
      want.setVisible(true);
      ownLayer = want;
    }
  };

  // ---------- camera ----------
  /** Map padding so the subject sits in the part of the map the panel leaves visible. */
  const padding = () => {
    if (!open || el.hidden) return { top: 0, bottom: 0, left: 0, right: 0 };
    const r = el.getBoundingClientRect();
    const c = map.getCanvas().getBoundingClientRect();
    if (isPhone()) return { top: 60, bottom: Math.max(0, c.bottom - r.top), left: 0, right: 0 };
    return { top: 0, bottom: 0, left: Math.max(0, r.right - c.left), right: 0 };
  };
  const flyTo = (target: { center: [number, number]; zoom: number; pitch: number; bearing: number }, pad = true) => {
    camera.stopFollow();
    if (camera.isFlythrough()) camera.toggleFlythrough();
    flying = true;
    orbiting = false;
    map.flyTo({ ...target, padding: pad ? padding() : { top: 0, bottom: 0, left: 0, right: 0 }, speed: 0.55, curve: 1.45, essential: false, maxDuration: 9000 });
    const done = () => { flying = false; orbiting = view.kind !== 'list'; };
    map.once('moveend', done);
  };
  const shotOf = (s: TourStop) => ({ center: [s.lon, s.lat] as [number, number], zoom: s.zoom, pitch: s.pitch, bearing: s.bearing });
  const vpOverview = (v: Viewpoint) => ({ center: [v.lon, v.lat] as [number, number], zoom: v.eyeM > 80 ? 14.6 : 15.8, pitch: 62, bearing: (v.look + 180) % 360 });
  /** Stand at the viewpoint at its viewing height, looking along `look` towards the skyline. */
  const lookFrom = (v: Viewpoint) => {
    const o = map.calculateCameraOptionsFromCameraLngLatAltRotation([v.lon, v.lat], Math.max(12, v.eyeM), v.look, 77);
    camera.stopFollow();
    if (camera.isFlythrough()) camera.toggleFlythrough();
    flying = true;
    orbiting = false;
    map.flyTo({ center: o.center, zoom: o.zoom, pitch: o.pitch ?? 77, bearing: o.bearing ?? v.look, padding: { top: 0, bottom: 0, left: 0, right: 0 }, speed: 0.6, curve: 1.4, essential: false, maxDuration: 9000 });
    map.once('moveend', () => { flying = false; });
  };
  const clearPadding = () => {
    const p = map.getPadding();
    if (p.top || p.bottom || p.left || p.right) map.easeTo({ padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
  };

  // slow orbit while reading; a touch on the map pauses it (and the auto-advance)
  const touched = () => { touchedAt = performance.now(); if (auto && autoAt) autoAt = performance.now() + AUTO_DWELL_MS; };
  const cv = map.getCanvasContainer();
  cv.addEventListener('pointerdown', touched);
  cv.addEventListener('wheel', touched, { passive: true });
  let last = performance.now();
  const loop = (t: number) => {
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    if (open && orbiting && !flying && view.kind === 'stop' && t - touchedAt > IDLE_AFTER_TOUCH_MS && !map.isMoving() && !camera.isFollowing()) {
      map.jumpTo({ bearing: map.getBearing() + ORBIT_DEG_PER_S * dt * (reducedMotion() ? 0.3 : 1) });
    }
    if (open && auto && autoAt && view.kind === 'stop') {
      const left = autoAt - t;
      autoBtn.style.setProperty('--p', String(Math.max(0, Math.min(1, 1 - left / AUTO_DWELL_MS))));
      if (left <= 0) { autoAt = 0; step(1); }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  // ---------- footer controls ----------
  const prevBtn = h('button', { class: 'lb-gt-btn', type: 'button', title: 'Previous stop' }, icon('back'), h('span', { text: 'Prev' }));
  const autoLabel = h('span', { text: 'Auto' });
  const autoBtn = h('button', { class: 'lb-gt-btn lb-gt-auto', type: 'button', 'aria-pressed': 'false', title: 'Move on to the next stop by itself' }, icon('play'), autoLabel);
  const nextLabel = h('span', { text: 'Next' });
  const nextBtn = h('button', { class: 'lb-gt-btn lb-gt-btn--primary', type: 'button', title: 'Next stop' }, nextLabel, h('span', { class: 'lb-gt-flip' }, icon('back')));
  prevBtn.addEventListener('click', () => step(-1));
  nextBtn.addEventListener('click', () => step(1));
  autoBtn.addEventListener('click', () => setAuto(!auto));
  const setAuto = (on: boolean) => {
    auto = on;
    autoBtn.setAttribute('aria-pressed', String(on));
    autoBtn.classList.toggle('is-on', on);
    autoBtn.replaceChildren(icon(on ? 'pause' : 'play'), autoLabel);
    autoAt = on && view.kind === 'stop' ? performance.now() + AUTO_DWELL_MS : 0;
    autoBtn.style.setProperty('--p', '0');
  };

  function step(d: number) {
    if (view.kind !== 'stop') return;
    const i = view.i + d;
    if (i < 0) return;
    if (i >= view.tour.stops.length) { setAuto(false); return; }
    showStop(view.tour, i);
  }

  // ---------- views ----------
  const photo = (p: WikiPage | null, alt: string) => {
    if (!p?.thumb) return null;
    const img = h('img', { class: 'lb-gt-img', src: p.thumb.url, alt, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => fig.remove());
    const fig = h('figure', { class: 'lb-gt-photo' }, img,
      p.thumb.file ? h('a', { class: 'lb-gt-credit', href: p.thumb.file, target: '_blank', rel: 'noopener noreferrer', title: 'Photo author and licence', text: 'Photo: Wikimedia' }) : null);
    return fig;
  };
  const blurb = (p: WikiPage | null, fallback?: string) => {
    if (!wiki && !fallback) return h('p', { class: 'lb-gt-text is-loading', text: 'Loading the Wikipedia summary…' });
    const text = p?.extract ? shortBlurb(p.extract, isPhone() ? 260 : 340) : fallback ?? '';
    if (!text) return null;
    return h('div', { class: 'lb-gt-text' },
      h('p', { text }),
      p ? h('a', { class: 'lb-gt-more', href: p.url, target: '_blank', rel: 'noopener noreferrer', text: p.lang === 'de' ? 'More on Wikipedia (German) ↗' : 'More on Wikipedia ↗' }) : null);
  };

  function renderList() {
    setText(kicker, 'Explore Berlin');
    kicker.style.removeProperty('--c');
    backBtn.hidden = true;
    const now = Date.now();
    const tours = TOURS.map((t) => {
      const b = h('button', { class: 'lb-gt-tour', type: 'button' },
        h('span', { class: 'lb-gt-tour-bar' }),
        h('span', { class: 'lb-gt-tour-main' },
          h('span', { class: 'lb-gt-tour-title', text: t.title }),
          h('span', { class: 'lb-gt-tour-sub', text: `${t.stops.length} stops · ${km(tourLength(t))} · ${t.area}` })),
        active?.tour === t ? h('span', { class: 'lb-gt-tag', text: `Stop ${active.i + 1}` }) : icon('play'));
      b.style.setProperty('--c', t.color);
      b.addEventListener('click', () => showStop(t, active?.tour === t ? active.i : 0));
      return h('li', {}, b);
    });
    const vps = VIEWPOINTS.map((v) => {
      const s = sunStatus(now, v.lat, v.lon);
      const b = h('button', { class: 'lb-gt-vp', type: 'button', 'data-phase': s.phase },
        h('span', { class: 'lb-gt-vp-name', text: v.name }),
        h('span', { class: 'lb-gt-vp-h', text: v.height }));
      b.addEventListener('click', () => showViewpoint(v));
      return h('li', {}, b);
    });
    const s = sunStatus(now);
    const sun = h('div', { class: 'lb-gt-sun lb-gt-sun--mini', 'data-phase': s.phase },
      icon(s.phase === 'night' ? 'moon' : 'sun'), h('strong', { text: s.headline }), s.detail ? h('span', { text: s.detail }) : null);
    body.replaceChildren(
      h('h2', { class: 'lb-gt-title', text: 'Tours & viewpoints' }),
      h('ul', { class: 'lb-gt-tours', role: 'list' }, ...tours),
      h('div', { class: 'lb-gt-sec' }, h('span', { text: 'Viewpoints' }), sun),
      h('ul', { class: 'lb-gt-vps', role: 'list' }, ...vps),
    );
    foot.replaceChildren();
    foot.hidden = true;
  }

  function showStop(tour: Tour, i: number) {
    view = { kind: 'stop', tour, i };
    if (active?.tour !== tour) tourLayer(tour);
    active = { tour, i };
    setOpen(true);
    render();
    flyTo(shotOf(tour.stops[i]));
    if (auto) autoAt = performance.now() + AUTO_DWELL_MS + 6000; // + the flight
    body.scrollTop = 0;
  }

  function renderStop(tour: Tour, i: number) {
    const s = tour.stops[i];
    const p = page(s.wiki);
    backBtn.hidden = false;
    kicker.replaceChildren(h('span', { class: 'lb-gt-dot' }), h('span', { text: `${tour.title} · ${i + 1} of ${tour.stops.length}` }));
    kicker.style.setProperty('--c', tour.color);
    const dots = h('ol', { class: 'lb-gt-dots', 'aria-label': 'Stops' }, ...tour.stops.map((x, k) => {
      const b = h('button', { type: 'button', class: k === i ? 'is-on' : k < i ? 'is-done' : '', title: x.name, 'aria-label': `Stop ${k + 1}: ${x.name}` });
      b.addEventListener('click', () => showStop(tour, k));
      return h('li', {}, b);
    }));
    dots.style.setProperty('--c', tour.color);
    const next = tour.stops[i + 1];
    const hint = h('section', { class: 'lb-gt-next', 'aria-live': 'polite' });
    if (next) {
      hint.append(h('div', { class: 'lb-gt-next-head' }, h('span', { text: 'Next stop' }), h('strong', { text: next.name }), h('span', { class: 'lb-gt-next-d', text: km(distM(s.lon, s.lat, next.lon, next.lat)) })));
      hint.append(h('div', { class: 'lb-gt-next-body' }, h('p', { class: 'lb-gt-muted', text: 'Finding a connection…' })));
      void fillHint(hint.lastElementChild as HTMLElement, s, next, renderSeq);
    } else {
      const more = h('button', { class: 'lb-gt-link', type: 'button', text: 'Pick another tour' });
      more.addEventListener('click', () => { exitTour(false); });
      hint.append(h('div', { class: 'lb-gt-next-head' }, h('span', { text: 'End of the tour' })), more);
    }
    body.replaceChildren(...kids(
      dots,
      h('div', { class: 'lb-gt-hero' }, photo(p, s.name),
        h('div', { class: 'lb-gt-heading' },
          h('h2', { class: 'lb-gt-title', text: s.name }),
          p?.description ? h('p', { class: 'lb-gt-desc', text: p.description.charAt(0).toUpperCase() + p.description.slice(1) }) : null)),
      blurb(p),
      hint,
    ));
    foot.hidden = false;
    prevBtn.disabled = i === 0;
    setText(nextLabel, next ? 'Next' : 'Done');
    nextBtn.disabled = false;
    nextBtn.onclick = next ? null : () => exitTour(false);
    foot.replaceChildren(prevBtn, autoBtn, nextBtn);
  }

  function rideRow(r: Ride, dir: ReturnType<typeof directionFor>, nd: Departure | null, nowS: number) {
    const late = nd && nd.delay != null && nd.delay >= 60 ? ` +${Math.round(nd.delay / 60)}` : '';
    const m = nd ? Math.floor(((nd.p ?? nd.t) - nowS) / 60) : 0;
    const sub = [dir ? `toward ${dir.headsign}` : '', dir ? `${dir.stops} stop${dir.stops === 1 ? '' : 's'}` : '', walkMin(r.walkFrom) > 1 ? `${walkMin(r.walkFrom)} min walk to the stop` : ''];
    if (!nd) sub.push('no departure in the next 90 min');
    const row = h('button', { class: 'lb-gt-ride', type: 'button', title: `Live departures at ${r.from.name}` },
      lineBadge(r.line, 'md'),
      h('span', { class: 'lb-gt-ride-main' },
        h('span', { class: 'lb-gt-ride-what' }, h('strong', { text: r.from.name }), h('span', { class: 'lb-gt-arrow', text: ' → ' }), h('strong', { text: r.to.name })),
        h('span', { class: 'lb-gt-ride-sub', text: sub.filter(Boolean).join(' · ') })),
      nd ? h('span', { class: `lb-gt-ride-when${nd.delay != null && nd.delay >= 180 ? ' is-late' : ''}` }, h('small', { text: 'next' }), h('span', { text: (m <= 0 ? 'now' : `${m} min`) + late })) : null);
    row.addEventListener('click', () => {
      // the live departures board (search panel); the tour keeps its place
      setOpen(false);
      window.dispatchEvent(new CustomEvent('lb:open-station', { detail: { id: r.from.id } }));
    });
    return row;
  }

  /** "U5 from Brandenburger Tor, 3 stops toward Hönow · next in 4 min" (or walk). */
  async function fillHint(box: HTMLElement, a: TourStop, b: TourStop, seq: number) {
    const d = distM(a.lon, a.lat, b.lon, b.lat);
    const walk = h('p', { class: 'lb-gt-walk' }, icon('pin'), h('span', { text: `Walk about ${walkMin(d)} min` }));
    if (d < 900) { box.replaceChildren(walk); return; }
    const stale = () => seq !== renderSeq || !box.isConnected;
    let nearA, nearB;
    try {
      [nearA, nearB] = await Promise.all([transitApi.search('', [a.lon, a.lat]), transitApi.search('', [b.lon, b.lat])]);
    } catch { nearA = nearB = null; }
    if (stale()) return;
    if (!nearA || !nearB) {
      box.replaceChildren(h('p', { class: 'lb-gt-muted', text: 'Timetable still loading…' }), walk);
      setTimeout(() => { if (!stale()) void fillHint(box, a, b, seq); }, 3000);
      return;
    }
    const rides = rankRides(nearA.stations, nearB.stations).slice(0, 5);
    const alt = walkMin(d) <= 40 ? walk : null;
    if (alt) setText(alt.lastElementChild!, `or walk about ${walkMin(d)} min`);
    // the best direct line that actually leaves soon (at night many don't run); else the best one, without a time
    let fallback: HTMLElement | null = null;
    for (const r of rides) {
      const line = await transitApi.line(r.line.key).catch(() => null);
      if (stale()) return;
      const dir = line ? directionFor(line, r.from.id, r.to.id) : null;
      if (line && !dir) continue; // the main pattern doesn't run from here to there
      const dep = await transitApi.departures(r.from.id, 80, 5400).catch(() => null);
      if (stale()) return;
      const nd = dep ? nextDeparture(dep.departures, r.line.key, dir ? [dir.headsign, ...dir.beyond] : [], dep.now) : null;
      const row = rideRow(r, dir, nd, dep?.now ?? 0);
      if (!nd) { fallback ??= row; continue; }
      // at night the next train can be an hour away: then walking comes first
      const waitMin = ((nd.p ?? nd.t) - (dep?.now ?? 0)) / 60;
      if (alt && waitMin > walkMin(d)) {
        setText(alt.lastElementChild!, `Walk about ${walkMin(d)} min, quicker than waiting`);
        box.replaceChildren(alt, row);
      } else box.replaceChildren(row, ...(alt ? [alt] : []));
      // keep "in N min" fresh while this stop is shown
      setTimeout(() => { if (!stale()) void fillHint(box, a, b, seq); }, 30_000);
      return;
    }
    if (fallback) { box.replaceChildren(fallback, ...(alt ? [alt] : [])); return; }
    setText(walk.lastElementChild!, `Walk about ${walkMin(d)} min`);
    box.replaceChildren(h('p', { class: 'lb-gt-muted', text: 'No direct line between the nearest stations.' }), walk);
  }

  function showViewpoint(v: Viewpoint) {
    view = { kind: 'viewpoint', vp: v, looking: false };
    setOpen(true);
    render();
    flyTo(vpOverview(v));
    window.dispatchEvent(new CustomEvent('lb:viewpoint-shown', { detail: { id: v.id } }));
    body.scrollTop = 0;
  }

  let sunBox: HTMLElement | null = null;
  /** "Sunset in 23 min" / "Golden hour now" / "Sunrise in 5 h 29 min", then the clock times. */
  const sunNode = (v: Viewpoint) => {
    const s = sunStatus(Date.now(), v.lat, v.lon);
    return h('div', { class: 'lb-gt-sun', 'data-phase': s.phase },
      icon(s.phase === 'night' ? 'moon' : 'sun'),
      h('div', {}, h('strong', { text: s.headline }), s.detail ? h('span', { text: s.detail }) : null));
  };

  function renderViewpoint(v: Viewpoint, looking: boolean) {
    const p = page(v.wiki);
    backBtn.hidden = false;
    kicker.replaceChildren(h('span', { class: 'lb-gt-dot' }), h('span', { text: 'Viewpoint' }));
    kicker.style.setProperty('--c', '#ffb266');
    sunBox = sunNode(v);
    const rows: [string, string][] = [['Viewing height', v.height], ['Access', v.access]];
    if (v.hours) rows.push(['Hours', v.hours.replace(/-/g, '–').replace(/;\s*/g, '; ')]);
    body.replaceChildren(...kids(
      h('div', { class: 'lb-gt-hero' }, photo(p, v.name),
        h('div', { class: 'lb-gt-heading' },
          h('h2', { class: 'lb-gt-title', text: v.name }),
          p?.description ? h('p', { class: 'lb-gt-desc', text: p.description.charAt(0).toUpperCase() + p.description.slice(1) }) : null)),
      sunBox,
      h('dl', { class: 'lb-gt-facts' }, ...rows.flatMap(([k, val]) => [h('dt', { text: k }), h('dd', { text: val })])),
      h('p', { class: 'lb-gt-note', text: v.hours ? 'Hours and access are indicative (OpenStreetMap); check before you go.' : 'Access is indicative; check before you go.' }),
      blurb(p, v.about),
    ));
    const look = h('button', { class: 'lb-gt-btn lb-gt-btn--primary', type: 'button' }, icon(looking ? 'back' : 'views'), h('span', { text: looking ? 'Back to the map view' : 'Look from here' }));
    look.addEventListener('click', () => {
      const vv = view.kind === 'viewpoint' ? view : null;
      if (!vv) return;
      vv.looking = !vv.looking;
      if (vv.looking) { el.classList.add('is-min'); lookFrom(v); } else { el.classList.remove('is-min'); flyTo(vpOverview(v)); }
      render();
    });
    foot.hidden = false;
    foot.replaceChildren(look);
  }

  function render() {
    renderSeq++;
    el.dataset.view = view.kind;
    if (view.kind === 'list') renderList();
    else if (view.kind === 'stop') renderStop(view.tour, view.i);
    else renderViewpoint(view.vp, view.looking);
    if (!wiki && view.kind !== 'list') {
      const v0 = view;
      void loadWiki()?.then(() => { if (view === v0 && open && wiki) render(); });
    }
  }

  // ---------- open / close ----------
  function setOpen(on: boolean) {
    if (on === open) return;
    open = on;
    if (on) {
      opts.closeOthers();
      el.hidden = false;
      el.classList.remove('is-in');
      void el.offsetWidth;
      el.classList.add('is-in');
      void loadWiki();
    } else {
      el.hidden = true;
      el.classList.remove('is-min', 'is-tall');
      orbiting = false;
      autoAt = 0;
      if (auto) setAuto(false);
      clearPadding();
      window.dispatchEvent(new CustomEvent('lb:viewpoint-shown', { detail: { id: null } }));
    }
  }
  function exitTour(close: boolean) {
    active = null;
    tourLayer(null);
    setAuto(false);
    view = { kind: 'list' };
    if (close) setOpen(false);
    else { render(); orbiting = false; }
  }
  closeBtn.addEventListener('click', () => setOpen(false));
  backBtn.addEventListener('click', () => {
    if (view.kind === 'stop') active = { tour: view.tour, i: view.i };
    view = { kind: 'list' };
    orbiting = false;
    el.classList.remove('is-min');
    setAuto(false);
    window.dispatchEvent(new CustomEvent('lb:viewpoint-shown', { detail: { id: null } }));
    render();
  });
  grab.addEventListener('click', () => { if (el.classList.contains('is-min')) el.classList.remove('is-min'); else el.classList.toggle('is-tall'); });
  // Esc closes the panel first (capture: before the HUD's own Esc handling)
  window.addEventListener('keydown', (e) => {
    if (!open || e.key !== 'Escape' || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    e.preventDefault();
    setOpen(false);
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!open || view.kind !== 'stop' || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === 'ArrowRight') { step(1); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { step(-1); e.preventDefault(); }
  });
  window.addEventListener('lb:viewpoint', (e) => {
    const id = (e as CustomEvent<{ id: string }>).detail?.id;
    const v = VIEWPOINTS.find((x) => x.id === id);
    if (v) showViewpoint(v);
  });
  // the sun line ticks on (and the list's sun summary)
  setInterval(() => {
    if (!open) return;
    tick++;
    if (view.kind === 'viewpoint' && sunBox?.isConnected) { const n = sunNode(view.vp); sunBox.replaceWith(n); sunBox = n; }
    else if (view.kind === 'list' && tick % 2 === 0) render();
  }, 30_000);

  // ---------- map drawing: the tour's route and numbered stops ----------
  const deckLayers = (_now: number): Layer[] => {
    if (!open || view.kind !== 'stop') return [];
    const { tour, i } = view;
    const c = hexRGB(tour.color);
    const path = tour.stops.map((s) => [s.lon, s.lat] as [number, number]);
    const data = tour.stops.map((s, k) => ({ s, k }));
    return [
      new PathLayer<[number, number][]>({
        id: 'tours-route', data: [path], getPath: (p) => p, getColor: [...c, 150], getWidth: 3, widthUnits: 'pixels',
        parameters: { depthWriteEnabled: false, depthCompare: 'always' } as any,
      }),
      new ScatterplotLayer<{ s: TourStop; k: number }>({
        id: 'tours-stops', data, getPosition: (d) => [d.s.lon, d.s.lat], getRadius: (d) => (d.k === i ? 11 : 8), radiusUnits: 'pixels',
        getFillColor: (d) => (d.k === i ? [...c, 255] : d.k < i ? [...c, 150] : [14, 18, 28, 230]) as any,
        stroked: true, getLineColor: [...c, 255], lineWidthMinPixels: 2, pickable: false,
        parameters: { depthWriteEnabled: false, depthCompare: 'always' } as any,
        updateTriggers: { getRadius: i, getFillColor: [i, tour.id] },
      }),
      new TextLayer<{ s: TourStop; k: number }>({
        id: 'tours-nums', data, getPosition: (d) => [d.s.lon, d.s.lat], getText: (d) => String(d.k + 1),
        getSize: 11, sizeUnits: 'pixels', getColor: (d) => (d.k <= i ? [12, 14, 20, 255] : [255, 255, 255, 240]) as any,
        fontWeight: 760, getTextAnchor: 'middle', getAlignmentBaseline: 'center', characterSet: '0123456789',
        parameters: { depthWriteEnabled: false, depthCompare: 'always' } as any,
        updateTriggers: { getColor: i },
      }),
    ];
  };

  return {
    el,
    /** Open the panel: the current tour stop if a tour is running, else the list. */
    open() {
      if (active) { showStop(active.tour, active.i); return; }
      view = { kind: 'list' };
      setOpen(true);
      render();
    },
    close: () => setOpen(false),
    toggle() { if (open) setOpen(false); else this.open(); },
    isOpen: () => open,
    startTour: (id: string, i = 0) => { const t = TOURS.find((x) => x.id === id); if (t) showStop(t, i); },
    showViewpoint: (id: string) => { const v = VIEWPOINTS.find((x) => x.id === id); if (v) showViewpoint(v); },
    deckLayers,
    /** Short-landscape phones use the desktop layout (a side panel). */
    layout: () => (isPhone() && !isShortLandscape() ? 'sheet' : 'panel'),
  };
}
