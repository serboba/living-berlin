// "Near me": one card with what's around you right now. Opened from the rail's More menu.
// Where: the browser's position (asked for on open); without one, or outside Berlin, the map centre, clearly labelled.
// What: the nearest 2–3 stations with their next departures (transit worker, as the search uses), the nearest bike /
// e-scooter (bikes + sharing layers' last poll), food & drink open now (food layer), the nearest landmark with its
// Wikipedia lead (landmarks layer), a Berlin Wall memorial if that layer is loaded, and the current weather. Nothing
// is fetched here except the departures: every row comes from a layer's cache through LayerController.nearby().
// Tap a station → its departures board (search panel); tap anything else → its info card, and the map flies there.
// Phone: a bottom sheet over the lower half, so the map stays visible above it.
import './nearby.css';
import { ScatterplotLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import { h, setText, hhmm } from './dom.ts';
import { icon, weatherIcon, weatherLabel, compassPoint } from './icons.ts';
import { lineBadge } from './search.ts';
import { transitApi } from '../transit/client.ts';
import { focus } from '../core/focus.ts';
import type { LayerController, NearbyItem, Selection } from '../core/types.ts';
import type { WeatherSource } from './types.ts';
import type { DeparturesResult, StationHit } from '../../../shared/transit-search.ts';
import { distM } from '../../../shared/geo.ts';
import { chooseOrigin, fmtDist, nextDepartures, pickStations, type GeoError, type Origin } from './nearby-pick.ts';

export interface NearbyOptions {
  map: maplibregl.Map;
  controllers: LayerController[];
  weather: WeatherSource | null;
  /** The HUD's showSelection (as wrapped by main.ts). */
  showSelection: (sel: Selection | null) => void;
  /** Close the other panels (search, menus, layers sheet). */
  closeOthers: () => void;
  onOpenChange?: () => void;
}

/** Sections fed by layer caches: controller id → heading, how many rows. */
const SECTIONS: { title: string; ids: string[]; n: number; empty: string }[] = [
  { title: 'Bikes & e-scooters', ids: ['bikes', 'sharing'], n: 3, empty: 'No bike or scooter data yet.' },
  { title: 'Food & drink open now', ids: ['food'], n: 3, empty: 'No places loaded yet.' },
  { title: 'Landmark', ids: ['landmarks'], n: 1, empty: 'No landmarks loaded yet.' },
  { title: 'Berlin Wall', ids: ['wall'], n: 1, empty: '' },
  { title: 'Nearest Wall piece', ids: ['wallpieces'], n: 1, empty: '' },
];
const REFRESH_MS = 30_000;
const isPhone = () => window.matchMedia('(max-width: 699px)').matches;

function delayText(d: number | null): { text: string; cls: string } {
  if (d === null) return { text: '', cls: 'is-plan' };
  if (Math.abs(d) < 60) return { text: 'on time', cls: 'is-ok' };
  const m = Math.round(Math.abs(d) / 60);
  return d > 0 ? { text: `+${m}`, cls: m >= 5 ? 'is-bad' : m >= 2 ? 'is-warn' : 'is-ok' } : { text: `−${m}`, cls: 'is-early' };
}
const inMin = (t: number, now: number) => { const m = Math.floor((t - now) / 60); return m <= 0 ? 'now' : `${m} min`; };

export function createNearby(opts: NearbyOptions) {
  const { map } = opts;
  const title = h('h2', { class: 'lb-near-title', text: 'Near you' });
  const where = h('p', { class: 'lb-near-where' });
  const relocate = h('button', { class: 'lb-iconbtn', type: 'button', title: 'Use my location again', 'aria-label': 'Use my location again' }, icon('locate'));
  const closeBtn = h('button', { class: 'lb-iconbtn', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close near me' }, icon('close'));
  const grab = h('button', { class: 'lb-near-grab', type: 'button', 'aria-label': 'Resize panel' });
  const note = h('p', { class: 'lb-near-note', role: 'status', hidden: true });
  const here = h('button', { class: 'lb-near-here', type: 'button', hidden: true }, icon('search'), 'Show what’s near the map centre');
  const body = h('div', { class: 'lb-near-body' });
  const el = h('section', { class: 'lb-near lb-glass', role: 'dialog', 'aria-label': 'Near me', hidden: true },
    grab,
    h('header', { class: 'lb-near-bar' }, h('span', { class: 'lb-near-ic' }, icon('locate')), h('div', { class: 'lb-near-head' }, title, where), relocate, closeBtn),
    note, here, body);

  let open = false;
  let hiddenForCard = false;
  let origin: Origin | null = null;
  let locating = false;
  let seq = 0;
  let timer = 0;
  let deps = new Map<number, DeparturesResult | null>();
  let stations: StationHit[] = [];
  let stationsAt = 0;
  const ctl = (id: string) => opts.controllers.find((c) => c.id === id);

  // ---------- where ----------
  function geolocate(): Promise<{ pos: { lon: number; lat: number; accuracy: number } | null; err: GeoError | null }> {
    if (!('geolocation' in navigator)) return Promise.resolve({ pos: null, err: 'unsupported' });
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ pos: { lon: p.coords.longitude, lat: p.coords.latitude, accuracy: p.coords.accuracy }, err: null }),
        (e) => resolve({ pos: null, err: e.code === 1 ? 'denied' : e.code === 3 ? 'timeout' : 'unavailable' }),
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
      );
    });
  }
  const centre = () => { const c = map.getCenter(); return { lon: c.lng, lat: c.lat }; };

  /** Screen area the panel leaves free for the map: [left, top, right, bottom] in px. */
  function freeArea(): [number, number, number, number] {
    const W = window.innerWidth, H = window.innerHeight;
    const rail = document.querySelector('.lb-rail')?.getBoundingClientRect();
    const right = rail ? rail.left - 8 : W;
    if (el.hidden) return [0, 0, right, H];
    const r = el.getBoundingClientRect();
    if (r.width > W * 0.8) {
      const brand = document.querySelector('.lb-brand')?.getBoundingClientRect();
      return [0, (brand?.bottom ?? 0) + 6, right, r.top];
    }
    return [r.right + 8, 0, right, H];
  }
  function flyTo(lon: number, lat: number, zoom: number, duration = 1300) {
    const [l, t, r, b] = freeArea();
    const W = window.innerWidth, H = window.innerHeight;
    map.flyTo({ center: [lon, lat], zoom, offset: [(l + r) / 2 - W / 2, (t + b) / 2 - H / 2], duration, essential: true });
  }

  async function locate(useDevice = true) {
    const my = ++seq;
    locating = useDevice;
    origin = chooseOrigin(null, null, centre());
    here.hidden = true;
    render();
    if (useDevice) {
      const { pos, err } = await geolocate();
      if (my !== seq || !open) return;
      locating = false;
      origin = chooseOrigin(pos, err, centre());
      if (origin.mode === 'you') flyTo(origin.lon, origin.lat, Math.max(map.getZoom(), 15.2));
    }
    await refresh(my, true);
  }

  // ---------- data ----------
  async function refresh(my = seq, newPlace = false) {
    const o = origin;
    if (!o) return;
    if (newPlace || Date.now() - stationsAt > 5 * 60_000) {
      const r = await transitApi.search('', [o.lon, o.lat]).catch(() => null);
      if (my !== seq) return;
      if (!r) {
        // the timetable is still loading in the worker: say so, and try again shortly
        stations = []; stationsAt = 0; deps = new Map();
        render();
        setTimeout(() => { if (my === seq && open) void refresh(my, true); }, 3000);
        return;
      }
      stations = pickStations(r.stations, 3);
      stationsAt = Date.now();
      deps = new Map();
    }
    render();
    const res = await Promise.all(stations.map((s) => transitApi.departures(s.id, 8, 3600).catch(() => null)));
    if (my !== seq) return;
    stations.forEach((s, i) => deps.set(s.id, res[i]));
    render();
  }

  // ---------- rendering ----------
  const sec = (head: string, ...kids: (Node | null)[]) => h('section', { class: 'lb-near-sec' }, h('h3', { class: 'lb-near-h', text: head }), ...kids);

  function weatherRow(): HTMLElement | null {
    const w = opts.weather?.get();
    if (!w) return null;
    const bits = [weatherLabel(w.icon, w.condition), w.windSpeed != null ? `wind ${Math.round(w.windSpeed)} km/h ${compassPoint(w.windDirection)}`.trim() : null,
      w.precipitation ? `${w.precipitation} mm` : null].filter(Boolean).join(' · ');
    return h('div', { class: 'lb-near-wx' }, icon(weatherIcon(w.icon, w.condition), 'lb-ic lb-near-wx-ic'),
      h('span', { class: 'lb-near-wx-t', text: w.temperature == null ? '–°' : `${Math.round(w.temperature)}°` }),
      h('span', { class: 'lb-near-wx-txt' }, h('span', { text: bits }), h('span', { class: 'lb-near-sub', text: `Berlin now${w.station ? ` · DWD station ${w.station}` : ''}` })));
  }

  function stationBlock(s: StationHit, now: number): HTMLElement {
    const d = deps.get(s.id);
    const list = d ? nextDepartures(d.departures, now, 3) : [];
    const rows = !deps.has(s.id) ? [h('li', { class: 'lb-near-dep is-wait', text: 'Loading departures…' })]
      : !list.length ? [h('li', { class: 'lb-near-dep is-wait', text: 'No departures in the next hour.' })]
      : list.map((x) => {
        const dl = delayText(x.delay);
        return h('li', { class: 'lb-near-dep' }, lineBadge(x.line, 'sm'), h('span', { class: 'lb-near-dep-to', text: x.headsign }),
          dl.text ? h('span', { class: `lb-dep-delay ${dl.cls}`, text: dl.text }) : null,
          h('span', { class: 'lb-near-dep-in', text: inMin(x.p ?? x.t, now) }));
      });
    return h('button', { class: 'lb-near-row lb-near-station', type: 'button', title: 'All departures', onclick: () => openStation(s) },
      h('span', { class: 'lb-near-main' },
        h('span', { class: 'lb-near-name' }, h('span', { text: s.name }), h('span', { class: 'lb-near-badges' }, ...s.lines.slice(0, 5).map((l) => lineBadge(l, 'sm')))),
        h('ol', { class: 'lb-near-deps' }, ...rows)),
      h('span', { class: 'lb-near-dist', text: fmtDist(s.dist ?? 0) }));
  }

  function itemRow(c: LayerController, it: NearbyItem): HTMLElement {
    const dot = h('i', { class: 'lb-near-dot' });
    dot.style.setProperty('--c', it.color);
    return h('button', { class: 'lb-near-row', type: 'button', onclick: () => openItem(c, it) },
      dot,
      h('span', { class: 'lb-near-main' }, h('span', { class: 'lb-near-name', text: it.title }), h('span', { class: 'lb-near-sub', text: it.detail }),
        it.blurb ? h('span', { class: 'lb-near-blurb', text: it.blurb }) : null),
      h('span', { class: 'lb-near-dist', text: fmtDist(it.dist) }));
  }

  function render() {
    if (!open) return;
    const o = origin;
    setText(title, !o || locating ? 'Finding you…' : o.mode === 'you' ? 'Near you' : 'Near the map centre');
    setText(where, !o ? '' : locating ? 'Asking your browser for your location' : o.mode === 'you'
      ? `Your location${o.accuracy ? ` · ±${o.accuracy < 1000 ? Math.round(o.accuracy) + ' m' : (o.accuracy / 1000).toFixed(1) + ' km'}` : ''}`
      : 'Map centre · move the map and tap below to look elsewhere');
    note.hidden = !o?.note;
    setText(note, o?.note ?? '');
    if (!o) { body.replaceChildren(); return; }
    const now = Date.now() / 1000;
    const kids: (Node | null)[] = [weatherRow()];
    kids.push(sec('Stations', stationsAt ? (stations.length ? h('div', { class: 'lb-near-list' }, ...stations.map((s) => stationBlock(s, now)))
      : h('p', { class: 'lb-near-empty', text: 'No stations within 1.5 km.' })) : h('p', { class: 'lb-near-empty', text: 'Loading the timetable…' })));
    for (const s of SECTIONS) {
      const items = s.ids.flatMap((id) => {
        const c = ctl(id);
        if (!c?.nearby) return [];
        try { return c.nearby(o.lon, o.lat, s.n).map((it) => ({ c, it })); } catch { return []; }
      }).sort((a, b) => a.it.dist - b.it.dist).slice(0, s.n);
      if (!items.length) { if (s.empty) kids.push(sec(s.title, h('p', { class: 'lb-near-empty', text: s.empty }))); continue; }
      kids.push(sec(s.title, h('div', { class: 'lb-near-list' }, ...items.map(({ c, it }) => itemRow(c, it)))));
    }
    kids.push(h('p', { class: 'lb-near-foot', text: `Departures from the timetable with live VBB delays where available · ${hhmm(Date.now())}` }));
    const scroll = body.scrollTop;
    body.replaceChildren(...kids.filter((k): k is Node => !!k));
    body.scrollTop = scroll;
  }

  // ---------- actions ----------
  function openStation(s: StationHit) {
    setOpen(false);
    window.dispatchEvent(new CustomEvent('lb:open-station', { detail: { id: s.id } }));
  }
  function openItem(c: LayerController, it: NearbyItem) {
    // the thing should be on the map: switch its layer on (leaving a focus view that would hide it)
    if (!c.visible) {
      if (focus.get() !== 'all') focus.set('all');
      c.setVisible(true);
    }
    const sel = it.select();
    if (isPhone()) { hiddenForCard = true; setOpen(false, true); }
    opts.showSelection(sel);
    if (isPhone()) {
      // the info card (~38 % of the screen) covers the bottom
      map.flyTo({ center: [it.lon, it.lat], zoom: Math.max(map.getZoom(), 16), offset: [0, -0.19 * window.innerHeight], duration: 1200, essential: true });
    } else flyTo(it.lon, it.lat, Math.max(map.getZoom(), 16), 1200);
  }

  function setOpen(on: boolean, keep = false) {
    if (on === open) return;
    open = on;
    el.hidden = !on;
    clearInterval(timer);
    if (on) {
      hiddenForCard = false;
      opts.closeOthers();
      el.classList.remove('is-in'); void el.offsetWidth; el.classList.add('is-in');
      if (!keep || !origin) void locate(true); else { render(); void refresh(); }
      timer = window.setInterval(() => void refresh(), REFRESH_MS);
    } else if (!keep) {
      seq++;
      hiddenForCard = false;
    }
    opts.onOpenChange?.();
  }

  // "Show what's near the map centre" appears once the map has moved away from where we looked
  map.on('moveend', () => {
    if (!open || !origin || locating) return;
    const [l, t, r, b] = freeArea();
    const visible = map.unproject([(l + r) / 2, (t + b) / 2]);
    here.hidden = distM(origin.lon, origin.lat, visible.lng, visible.lat) < 400;
  });
  here.addEventListener('click', () => {
    const [l, t, r, b] = freeArea();
    const v = map.unproject([(l + r) / 2, (t + b) / 2]);
    seq++;
    origin = { lon: v.lng, lat: v.lat, mode: 'centre', accuracy: null, note: null };
    here.hidden = true;
    void refresh(seq, true);
  });
  relocate.addEventListener('click', () => void locate(true));
  closeBtn.addEventListener('click', () => setOpen(false));
  grab.addEventListener('click', () => el.classList.toggle('is-tall'));
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } });

  // ---------- map: "you are here" ----------
  const ON_TOP = { depthCompare: 'always', depthWriteEnabled: false } as const;
  function deckLayers(nowMs: number): Layer[] {
    const o = origin;
    if ((!open && !hiddenForCard) || !o) return [];
    const pulse = (nowMs % 2000) / 2000;
    const col: [number, number, number] = o.mode === 'you' ? [66, 156, 255] : [244, 193, 63];
    const out: Layer[] = [];
    if (o.mode === 'you' && o.accuracy && o.accuracy < 2000) {
      out.push(new ScatterplotLayer({
        id: 'near-acc', data: [o], getPosition: (d: Origin) => [d.lon, d.lat], getRadius: o.accuracy, radiusUnits: 'meters',
        getFillColor: [...col, 28], stroked: true, getLineColor: [...col, 90], lineWidthMinPixels: 1, parameters: ON_TOP,
      }));
    }
    out.push(new ScatterplotLayer({
      id: 'near-pulse', data: [o], getPosition: (d: Origin) => [d.lon, d.lat], getRadius: 8 + 22 * pulse, radiusUnits: 'pixels',
      getFillColor: [...col, Math.round(90 * (1 - pulse))], parameters: ON_TOP, updateTriggers: { getRadius: pulse, getFillColor: pulse },
    }), new ScatterplotLayer({
      id: 'near-dot', data: [o], getPosition: (d: Origin) => [d.lon, d.lat], getRadius: 7, radiusUnits: 'pixels',
      getFillColor: [...col, 255], stroked: true, getLineColor: [255, 255, 255, 255], lineWidthMinPixels: 2.5, parameters: ON_TOP,
    }));
    return out;
  }

  return {
    el,
    isOpen: () => open,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!open),
    /** The info card closed: if the sheet was tucked away for it (phones), bring it back as it was. */
    selectionCleared: () => { if (hiddenForCard && !open) setOpen(true, true); },
    deckLayers,
  };
}
