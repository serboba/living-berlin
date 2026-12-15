// Living Berlin's HUD on the engine: the classic app's information brought back around the engine's top bar.
//   brand card (clock, weather, byline) · transit bar (mode filters + quick search) under the top bar · layer dock in the
//   Layers drawer · search with live departure boards · More drawer (menu parity) · detailed vehicle and station cards
//   · a quieter City activity list.
// main.ts calls mountHud() once, after the App exists. The App takes its hooks through `app.hud` (ui/app.ts).
import './hud.css';
import './theme.css';
import { h, svg } from '../../ui/dom.ts';
import type { Engine } from '../../engine/engine.ts';
import type { Live } from '../../live/store.ts';
import type { Fleet } from '../../live/fleet.ts';
import type { App } from '../../ui/app.ts';
import type { Clock } from '../../ui/clock.ts';
import { layer, saveLayers } from '../../live/layers.ts';
import { toLat, toLon, toX, toZ } from '../../../../shared/geo.ts';
import { transitApi } from '../../../../../web/src/transit/client.ts';
import { cleanStop, stationName, type Departure } from '../../../../../shared/transit-search.ts';
import { api } from '../api.ts';
import { createBrand } from './brand.ts';
import { createDock } from './dock.ts';
import { createModes, focusModule } from './modes.ts';
import { createSearch } from './search.ts';
import { createBoard } from './board.ts';
import { createMore, FEATURES } from './more.ts';
import { PRESETS } from '../extras/index.ts';
import { tidyFeed } from './feed.ts';
import { layerInfo } from './stats.ts';
import { setWatch, stationCard, vehicleCard } from './vehicle.ts';
import { hhmm, icon, isPhone } from './util.ts';
import { createLayout } from './layout.ts';

export interface HudContext {
  en: Engine; live: Live; fleet: Fleet; app: App; clock: Clock;
  /** redraw what depends on the layer switches (world glyphs, radar drape, baked overlays, feed) */
  layersChanged: () => void;
  /** the engine's "Plain model" switch */
  plain: { get: () => boolean; set: (v: boolean) => void };
}

const MORE_ICON = 'M5.5 12h.01M12 12h.01M18.5 12h.01';

export function mountHud(c: HudContext) {
  const { en, live, fleet, app, clock } = c;
  document.body.classList.add('lbh');
  const say = (s: string) => app.say(s);

  // ---- "Where is my bus?": a tapped departure selects its vehicle and frames it with the stop
  const pick = async (x: Departure, st: { id: number; name: string; lon: number; lat: number }) => {
    const id = 'transit:' + x.key, tr = fleet.tracks.get(id), e = live.entities.get(id) ?? tr?.e;
    const sx = toX(st.lon), sz = toZ(st.lat);
    setWatch({ key: x.key, station: st.name, t: x.t, p: x.p });
    if (!e) {
      // not on its way yet (or just ended): say when and where it sets off
      const d = await transitApi.trip(x.key).catch(() => null);
      say(d && d.stops.length ? `${x.line.name} to ${stationName(x.headsign)} sets off from ${cleanStop(d.origin)} at ${hhmm((d.stops[0].p ?? d.stops[0].t) * 1000)}` : `${x.line.name} is not on its way yet`);
      en.rig.flyTo({ x: sx, z: sz, dist: Math.min(en.rig.goal.dist, 1400) });
      return;
    }
    if (isPhone()) app.close();
    app.select({ t: 'entity', id });
    const vx = tr ? tr.x : toX(e.lon), vz = tr ? tr.z : toZ(e.lat), span = Math.hypot(vx - sx, vz - sz), fov = (en.rig.cam.fov * Math.PI) / 180;
    const dist = Math.min(30000, Math.max(900, (span * 1.6 + 260) / (2 * Math.tan(fov / 2))));
    en.rig.flyTo({ x: (vx + sx) / 2, z: (vz + sz) / 2, dist, tilt: Math.max(en.rig.goal.tilt, 50) });
  };
  const boards = new Map<number, ReturnType<typeof createBoard>>();
  const boardFor = (id: number) => { let b = boards.get(id); if (!b) { b = createBoard(id, { pick, limit: 10 }); boards.set(id, b); if (boards.size > 4) { const [k, o] = boards.entries().next().value!; o.stop(); boards.delete(k); } } b.start(); return b.el; };

  // ---- pieces
  const brand = createBrand(live, clock, () => en.night > 0.5);
  const dock = createDock({
    changed: c.layersChanged, sources: () => app.toggle('sources'), about: () => app.toggle('about'),
    view: [
      { name: 'Underground', get: () => !!fleet.xray, set: (v) => app.underground(v) },
      { name: 'Names', get: () => app.labelsOn(), set: (v) => app.setLabels(v) },
      { name: 'Trails', get: () => fleet.trails, set: (v) => { fleet.trails = v; } },
      { name: 'Plain model', get: c.plain.get, set: c.plain.set },
    ],
  });
  const search = createSearch({
    places: () => app.poi, entities: () => live.entities.values(),
    select: (id) => app.select({ t: 'entity', id }, true),
    place: (p) => app.select({ t: 'place', name: p.n, kind: p.k, x: p.x, z: p.z }, true),
    station: (s) => { const id = 'transit-station:' + s.id; if (isPhone()) app.close(); if (live.entities.has(id)) app.select({ t: 'entity', id }, true); else app.fly(s.lon, s.lat, 900); },
    pick, close: () => app.close(),
  });
  const searchOpen = () => !!document.querySelector('.drawer.d-search:not([hidden])');
  const modes = createModes(fleet, c.layersChanged, say, {
    input: (q) => { if (!searchOpen()) app.toggle('search'); search.setQuery(q); },
    focus: () => { if (!searchOpen()) app.toggle('search'); },
  });
  let flythrough = false;
  const more = createMore({
    say, close: () => app.close(),
    args: { divided: () => [!layer('divided').on] },
    presets: PRESETS.map((p) => ({ key: p.key, name: p.name, area: p.area, go: () => void import('../extras/index.ts').then((m) => m.flyToPreset(p.key)).catch(() => app.fly(p.lon, p.lat, 2200)) })),
    state: { flythrough: () => flythrough && en.rig.drift !== 0, flat: () => en.rig.goal.tilt > 80, divided: () => layer('divided').on, radar: () => layer('radar').on },
    tours: () => app.toggle('places'), ambient: () => app.setAmbient(true), sources: () => app.toggle('sources'), about: () => app.toggle('about'),
    layers: (g) => { app.close(); layout.open(); dock.setFilter(g); },
    timeline: { get: () => layout.timeline.get(), set: (v) => layout.timeline.set(v) },
    stub: {
      flythrough: () => { flythrough = !(flythrough && en.rig.drift !== 0); en.rig.drift = flythrough ? 3.5 : 0; return flythrough ? 'Fly-through: drag or press a key to stop' : 'Fly-through off'; },
      twoD: () => { const flat = en.rig.goal.tilt > 80; en.rig.flyTo(flat ? { tilt: 45 } : { tilt: 89, az: 0 }, 1.2); return flat ? '3D view' : 'Map from above'; },
      north: () => { en.rig.flyTo({ az: 0 }, 0.8); },
      divided: () => { const on = !layer('divided').on; layer('divided').on = on; if (on) layer('wall').on = true; saveLayers(); c.layersChanged(); return on ? 'Divided Berlin: the sectors, 1945–1990' : 'Divided Berlin off'; },
      tutorial: () => { app.toggle('about'); },
      permalink: () => { void navigator.clipboard?.writeText(location.href).catch(() => {}); return 'Link to this view copied'; },
      shortcuts: () => { more.showKeys(); },
      nearby: () => { void nearby(); },
      radar: () => { const r: any = live.get('radar'); if (!layer('radar').on) { layer('radar').on = true; saveLayers(); c.layersChanged(); } return r?.frames?.length ? `Rain radar on: ${r.frames.length} pictures, ${hhmm(r.frames[0].t)}–${hhmm(r.frames[r.frames.length - 1].t)}` : 'Rain radar on (no recent picture yet)'; },
    },
  });
  async function nearby() {
    const g = en.rig.goal, r = await api.near(toLat(g.z), toLon(g.x), 600), box = more.nearbyBox;
    const l = r.entities.filter((e) => ['station', 'bikeshare', 'place', 'gauge'].includes(e.kind)).slice(0, 10);
    box.hidden = false;
    box.replaceChildren(h('div', { class: 'dh' }, h('h2', {}, 'Near the view')), ...(l.length ? l.map((e) => h('button', { class: 'near', type: 'button', onclick: () => { app.close(); app.select({ t: 'entity', id: e.id }, true); } }, h('span', {}, e.label), h('em', {}, `${e.d} m`))) : [h('p', { class: 'quiet' }, 'Nothing listed within 600 m of the middle of the view.')]));
  }

  // ---- the App's hooks
  app.hud.drawer = (id, el) => {
    if (id !== 'layers') layout.lower(); // a drawer on a phone: the sheet steps down to its handle
    // Layers is the dock in the left column (or the phone's bottom sheet), not a drawer: open it and put the drawer away
    if (id === 'layers') { queueMicrotask(() => { app.close(); layout.open(); }); return true; }
    if (id === 'search') {
      el.classList.add('d-hud'); el.append(search.el);
      const g = en.rig.goal, q = modes.field.value; search.open(q, [toLon(g.x), toLat(g.z)]);
      if (document.activeElement !== modes.field) search.focus();
      return true;
    }
    if (id === 'more') { el.append(more.el); more.paint(); return true; }
    return false;
  };
  app.hud.entity = (e, under) => vehicleCard(e, under) ?? stationCard(e, boardFor);
  app.hud.ownsStations = true;
  // phone: a selected vehicle, station or place opens as a small peek at the bottom; tap it to open the full card
  {
    const panelEl = () => document.querySelector<HTMLElement>('aside.panel');
    const sel0 = app.select.bind(app);
    (app as any).select = (s: any, fly?: boolean) => { sel0(s, fly); const p = panelEl(); if (p) p.classList.toggle('peek', !!s && isPhone()); };
    // on the card element itself (it stays while its content is redrawn about once a second), on pointer up
    panelEl()?.addEventListener('pointerup', (e) => {
      const p = e.currentTarget as HTMLElement, t = e.target as HTMLElement;
      if (!p.classList.contains('peek') || t.closest?.('button,a,input,select,label')) return;
      p.classList.remove('peek'); p.scrollTop = 0;
    });
  }
  app.hud.feed = tidyFeed;
  app.renderFeed();

  // ---- on screen
  const ui = document.getElementById('ui')!;
  const layout = createLayout({ brand: brand.el, dock, button: () => document.getElementById('b-layers') });
  ui.append(layout.col, modes.el);
  const layersBtn = document.getElementById('b-layers');
  // one handler only: the App's own click listener would also open the dock right after this toggled it closed,
  // so a click on an open panel did nothing. Capture runs first on the button; stop the App's listener.
  if (layersBtn) layersBtn.addEventListener('click', (e) => { e.stopImmediatePropagation(); layout.toggle(); }, true);
  // L toggles the dock (ahead of the App's own L, which would open its Layers drawer)
  addEventListener('keydown', (e) => {
    if (e.key !== 'l' && e.key !== 'L') return;
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]')) return;
    e.preventDefault(); e.stopImmediatePropagation(); layout.toggle();
  }, true);
  // a vehicle card on a phone needs the bottom of the screen: the sheet steps down to its handle
  const card = document.querySelector('.panel');
  if (card) new MutationObserver(() => { if (!(card as HTMLElement).hidden) layout.lower(); }).observe(card, { attributes: true, attributeFilter: ['hidden'] });
  const rail = document.querySelector('.rail');
  if (rail && !document.getElementById('b-more')) rail.append(h('button', { class: 'ib', id: 'b-more', type: 'button', title: 'More: views, fly-through, tours, credits', 'aria-label': 'More', onclick: () => app.toggle('more') }, svg(MORE_ICON)));
  // the classic app's icons on the engine's top bar, where the classic set has one
  for (const [id, name] of [['search', 'search'], ['layers', 'layers'], ['places', 'pin'], ['time', 'moon'], ['about', 'info'], ['more', 'more']] as const) {
    const b = document.getElementById('b-' + id); const old = b?.querySelector('svg');
    if (b && old) old.replaceWith(icon(name, 'lb-ic'));
  }

  // ---- once a second
  const tick = () => {
    brand.tick();
    layout.syncButton();
    // the classic accent follows the light: day, golden hour, dusk, night
    const n = en.night, mode = n > 0.75 ? 'night' : n > 0.4 ? 'dusk' : n > 0.12 ? 'golden' : 'day';
    if (document.documentElement.dataset.lbMode !== mode) document.documentElement.dataset.lbMode = mode;
    const s = layerInfo(live);
    modes.update(s.modes);
    if (dock.el.isConnected) dock.update(s.layers);
  };
  tick();
  const schedule = () => setTimeout(() => { tick(); schedule(); }, 1000 - (Date.now() % 1000) + 5); schedule();
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest?.('input,textarea')) return;
    if (e.key === 'Escape' && modes.get() !== 'all' && !document.querySelector('.drawer:not([hidden]), .panel:not([hidden])')) modes.set('all');
  });
  (window as any).lbHud = { modes, dock, search, more, focusModule: !!focusModule, features: FEATURES };
  return { modes, dock, search, more };
}
