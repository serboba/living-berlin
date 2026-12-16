// Living Berlin's features from the classic map that the engine did not have, in one place (docs/parity.md lists
// them all): shareable camera links in the classic format, camera views 1–8, 2D / 3D and north up, the fly-through,
// guided tours with cinematic flights (and a tour played as a film), the viewpoints with the sunset, the intro
// tutorial, keyboard shortcuts with a ? list, a pick list when a tap hits several things, "Near me", the rain radar
// timeline, the power mix, the e-scooter parking zones and the Divided Berlin view.
// Made once by main.ts after the App and BerlinCity. Each feature is also an exported function (startCinematic,
// startTutorial, toggle2D, northUp, openShortcuts, openDividedView, ...) for the HUD's menus; the engine's own top bar
// gets one "More" button with all of them.
import * as THREE from 'three';
import { TOURS, VIEWPOINTS } from '../../../../../shared/tours.ts';
import { toLat, toLon, toX, toZ } from '../../../../shared/geo.ts';
import type { Entity } from '../../../../shared/model.ts';
import type { Engine } from '../../engine/engine.ts';
import type { Pose } from '../../engine/camera.ts';
import type { Weather } from '../../engine/weather.ts';
import { layer, layerOfEntity, saveLayers } from '../../live/layers.ts';
import type { Live } from '../../live/store.ts';
import type { Fleet } from '../../live/fleet.ts';
import type { Tours } from '../../live/tours.ts';
import type { World } from '../../live/world.ts';
import { VIEWS, type App } from '../../ui/app.ts';
import { h } from '../../ui/dom.ts';
import { radarLoop } from '../feeds/radar-loop.ts';
import type { PowerReading } from '../adapters/power.ts';
import { filmAt, flightPose, flightSeconds, hopFor, lookFromPose, overviewPose, planFilm, readSeconds, shotPose, type CamPose, type Film } from './cine.ts';
import { formatCameraHash, parseCameraHash } from './permalink.ts';
import { nearPanel, pickList, powerLine, powerPanel, radarTimeline, runTutorial, sheet, shortcutsPanel, tutorialDone, type Hit, type NearRow } from './panels.ts';
import { Viewpoints3D, Zones3D } from './scene3d.ts';
import { EvGlow } from './ev3d.ts';
import { compass16, nextSunset } from './sun.ts';
import './extras.css';

/** The classic map's camera views (web/src/ui/camera.ts PRESETS), keys 1–8. */
export const PRESETS: { key: string; name: string; area: string; lon: number; lat: number; zoom: number; pitch: number; bearing: number }[] = [
  { key: '1', name: 'Overview', area: 'All of Berlin', lon: 13.404, lat: 52.507, zoom: 10.7, pitch: 42, bearing: -8 },
  { key: '2', name: 'Unter den Linden', area: 'Mitte', lon: 13.3965, lat: 52.5172, zoom: 14.3, pitch: 62, bearing: -22 },
  { key: '3', name: 'Alexanderplatz', area: 'Fernsehturm', lon: 13.4094, lat: 52.5208, zoom: 15.7, pitch: 70, bearing: 32 },
  { key: '4', name: 'Brandenburger Tor', area: 'Pariser Platz', lon: 13.3777, lat: 52.5163, zoom: 16.4, pitch: 68, bearing: 84 },
  { key: '5', name: 'Potsdamer Platz', area: 'Tiergarten', lon: 13.3759, lat: 52.5094, zoom: 16, pitch: 68, bearing: -38 },
  { key: '6', name: 'Oberbaumbrücke', area: 'Spree, Kreuzberg', lon: 13.4456, lat: 52.5018, zoom: 16.2, pitch: 66, bearing: 122 },
  { key: '7', name: 'Tempelhofer Feld', area: 'Neukölln', lon: 13.4015, lat: 52.4738, zoom: 14.1, pitch: 56, bearing: -12 },
  { key: '8', name: 'Westkreuz', area: 'Charlottenburg', lon: 13.2836, lat: 52.5011, zoom: 15.6, pitch: 64, bearing: 46 },
];
/** The whole divided city, as BerlinCity's Divided Berlin view frames it. */
const DIVIDED_OVERVIEW: Partial<Pose> = { x: toX(13.4), z: toZ(52.505), dist: 30000, az: 0, tilt: 38 };
const FLY_DEG_S = 2.4, RESUME_MS = 5000, TOUR_ORBIT = 1.6;

interface Deps { app: App; world: World; fleet: Fleet; tours: Tours; weather: Weather; city?: { pick(x: number, y: number): string | null } }

let X: Extras | null = null;
const need = () => { if (!X) throw new Error('Living Berlin extras are not started'); return X; };
// ---- the functions the HUD's menus call ------------------------------------------------------------------------
/** Play a guided tour as a film (cinematic flights stop to stop, a slow orbit at each); the first tour by default. */
export const startCinematic = (tourId?: string) => need().film(tourId ?? TOURS[0].id);
export const stopCinematic = () => need().stopFilm();
/** The slow orbit around the middle of the view (classic "fly-through"); resumes 5 s after the visitor lets go. */
export const toggleFlythrough = (on?: boolean) => need().flythrough(on);
/** Ambient (screensaver) mode: the engine's own, with Berlin's views and landmarks added to what it picks from. */
export const toggleAmbient = () => { const a = need().d.app; a.setAmbient(!a.ambient); };
export const startTutorial = () => need().tutorial();
export const toggle2D = () => need().toggle2D();
export const northUp = () => need().en.rig.flyTo({ az: 0 }, 0.9);
export const openShortcuts = () => shortcutsPanel();
/** Divided Berlin: on (flies to the overview), or, when on already, back to the overview; off with `false`. */
export const openDividedView = (on = true) => need().divided(on);
export const openPowerPanel = () => need().power();
export const openNearMe = () => need().nearMe();
export const openViewpoints = () => need().viewpoints();
export const flyToPreset = (key: string) => need().preset(key);
export const copyShareLink = () => need().share();
export const toggleRadarPlay = () => radarLoop.setPlaying(!radarLoop.playing);

export class Extras {
  private player: { a: CamPose; b: CamPose; t: number; T: number; hop: number; then?: () => void } | null = null;
  private filmRun: { tour: string; f: Film; t: number; stop: number; idx: number[] } | null = null;
  private fly = false; private lastUser = 0; private tourKey = ''; private vp: Viewpoints3D; private zones: Zones3D; private tilt3D = 40;
  private bar = h('div', { id: 'xx-vpbar', hidden: true }); private more: HTMLElement | null = null;
  constructor(public en: Engine, private live: Live, public d: Deps) {
    X = this; this.vp = new Viewpoints3D(en); this.zones = new Zones3D(en); new EvGlow(en, live); document.body.append(this.bar);
    const prev = en.rig.onUser; en.rig.onUser = () => { prev?.(); this.lastUser = performance.now(); this.player = null; if (this.filmRun) this.stopFilm(true); };
    en.onFrame.push((dt) => this.frame(dt));
    radarTimeline(radarLoop, () => layer('radar').on && !d.app.ambient);
    addEventListener('keydown', (e) => this.key(e), true);
    en.canvas.addEventListener('click', (e) => this.click(e), true);
    addEventListener('hashchange', () => { const p = parseCameraHash(location.hash, en.canvas.clientHeight || innerHeight); if (p && location.hash !== this.hash()) en.rig.flyTo(p); });
    this.addViews(); this.hookWelcome();
    // the HUD (berlin/hud/more.ts) has its own More drawer that calls the exported functions below; without it, ours
    setTimeout(() => this.mountMore(), 1500);
    setInterval(() => this.writeHash(), 1500);
    setTimeout(() => { const lb = (window as any).lb; if (lb) lb.extras = this; }, 0);
  }

  // ------------------------------------------------------------ every frame
  private frame(dt: number) {
    const rig = this.en.rig, app = this.d.app, sel = app.sel?.t === 'entity' ? app.sel.id : null;
    this.vp.update(layer('viewpoints').on || sel?.startsWith('viewpoints:') ? sel : null); this.zones.update(); this.renderBar(sel);
    // a cinematic flight in progress
    if (this.filmRun) this.filmStep(dt);
    else if (this.player) {
      const p = this.player; p.t = Math.min(p.T, p.t + dt); rig.snap(flightPose(p.a, p.b, p.t / p.T, p.hop));
      if (p.t >= p.T) { this.player = null; p.then?.(); }
    }
    // a tour stop chosen in the tour bar: fly there on the stop's own shot, then orbit slowly while it is read
    const T = this.d.tours, key = T.current ? `${T.current.id}:${T.at}` : '';
    if (key !== this.tourKey) { this.tourKey = key; if (key && !this.filmRun) { const s = this.shotOf(T.current!.id, T.at); if (s) this.cine(s, () => { if (this.tourKey === key) rig.drift = TOUR_ORBIT; }); } }
    // the fly-through comes back by itself a few seconds after the visitor lets go
    if (this.fly && !rig.follow && !this.player && !this.filmRun && rig.drift === 0 && performance.now() - this.lastUser > RESUME_MS) rig.drift = FLY_DEG_S;
  }

  /** Fly the camera to `b` on a cinematic path (rises over the city, lands softly). */
  cine(b: CamPose, then?: () => void) { const a = { ...this.en.rig.pose }; this.en.rig.drift = 0; this.player = { a, b, t: 0, T: flightSeconds(a, b), hop: hopFor(a, b), then }; }

  /** The camera shot of a tour stop: its classic per-stop shot, or for the viewpoints a three-quarter view. */
  private shotOf(tourId: string, i: number): CamPose | null {
    const H = this.en.canvas.clientHeight || innerHeight;
    if (tourId === 'viewpoints') { const v = VIEWPOINTS[i]; return v ? overviewPose(v) : null; }
    const s = TOURS.find((t) => t.id === tourId)?.stops[i]; return s ? shotPose(s, H) : null;
  }

  // ------------------------------------------------------------ tours as films
  /** Play a tour as a film, from stop `from` on (the tour bar's Back and Next restart it there). */
  film(tourId: string, from = 0) {
    const T = this.d.tours, t = T.tours.find((x) => x.id === tourId); if (!t) { this.d.app.say('The tours are still loading'); return; }
    this.flythrough(false); this.d.app.setAmbient(false);
    const idx = t.stops.map((_, i) => i).filter((i) => i >= from && this.shotOf(tourId, i)), shots = idx.map((i) => this.shotOf(tourId, i)!);
    if (!shots.length) return;
    const f = planFilm({ ...this.en.rig.pose }, shots, idx.map((i) => readSeconds(t.stops[i].t)), TOUR_ORBIT);
    this.filmRun = { tour: tourId, f, t: 0, stop: -1, idx }; this.tourKey = `${tourId}:${idx[0]}`; document.body.classList.add('xx-filming');
    if (from === 0) this.d.app.say(`${t.title}: a film of ${t.stops.length} stops. Touch the map to take over.`);
  }
  private filmStep(dt: number) {
    const r = this.filmRun!, T = this.d.tours;
    // the visitor pressed Back or Next in the tour bar: carry on the film from that stop
    if (r.stop >= 0 && T.current?.id === r.tour && T.at !== r.idx[r.stop]) { this.film(r.tour, T.at); return; }
    if (r.stop >= 0 && !T.current) { this.stopFilm(); return; } // the tour was ended
    const at = filmAt(r.f, (r.t += dt));
    if (at.stop !== r.stop) { r.stop = at.stop; const n = r.idx[at.stop]; this.tourKey = `${r.tour}:${n}`; this.d.app.tour(r.tour, n); this.tourKey = `${r.tour}:${n}`; }
    this.en.rig.snap(at.pose);
    if (at.done) { this.stopFilm(); this.en.rig.drift = TOUR_ORBIT; }
  }
  stopFilm(byUser = false) { if (!this.filmRun) return; this.filmRun = null; document.body.classList.remove('xx-filming'); if (byUser) this.d.app.say('You have the camera. The tour stays open.'); }

  flythrough(on = !this.fly) { this.fly = on; this.en.rig.drift = on ? FLY_DEG_S : 0; if (on) { this.en.rig.stopFollow(); this.stopFilm(); } this.d.app.say(on ? 'Fly-through: a slow orbit. Let go and it carries on.' : 'Fly-through off'); this.syncMore(); }

  // ------------------------------------------------------------ camera
  toggle2D() { const g = this.en.rig.goal; if (g.tilt > 80) this.en.rig.flyTo({ tilt: this.tilt3D }, 0.9); else { this.tilt3D = g.tilt; this.en.rig.flyTo({ tilt: 89 }, 0.9); } this.syncMore(); }
  preset(key: string) { const p = PRESETS.find((q) => q.key === key); if (!p) return false; this.cine(shotPose(p, this.en.canvas.clientHeight || innerHeight)); this.d.app.say(`${p.name} · ${p.area}`); return true; }
  private hash() { return formatCameraHash(this.en.rig.goal, this.en.canvas.clientHeight || innerHeight); }
  /** Keep the address in step with the camera, quietly while something else drives it. */
  private writeHash() {
    if (!document.querySelector('.boot.out') && document.querySelector('.boot')) return;
    if (this.d.app.ambient || this.player || this.filmRun || this.en.rig.follow || this.en.rig.drift) return;
    const n = this.hash(); if (n !== location.hash) history.replaceState(history.state, '', `${location.pathname}${location.search}${n}`);
  }
  share() { const u = location.origin + location.pathname + this.hash(); void navigator.clipboard?.writeText(u).then(() => this.d.app.say('Link to this view copied'), () => this.d.app.say(u)); if (!navigator.clipboard) this.d.app.say(u); }

  /** Berlin's views for the Places drawer and ambient mode: the classic camera views, then the best-known landmarks. */
  private addViews() {
    const H = innerHeight, have = new Set(VIEWS.map((v) => v[0]));
    for (const p of PRESETS) if (!have.has(p.name) && p.key !== '1') { const s = shotPose(p, H); VIEWS.push([p.name, s]); have.add(p.name); }
    let done = false; const take = () => {
      if (done) return; const ls = [...this.live.entities.values()].filter((e) => e.source === 'landmarks' || e.source === 'museums'); if (ls.length < 20) return; done = true;
      ls.sort((a, b) => ((b.props as any).rank?.sitelinks ?? 0) - ((a.props as any).rank?.sitelinks ?? 0));
      for (const e of ls.slice(0, 14)) if (!have.has(e.label)) { VIEWS.push([e.label, { x: toX(e.lon), z: toZ(e.lat), dist: 900, az: Math.round(Math.random() * 360), tilt: 30 }]); have.add(e.label); }
    };
    this.live.onStatic.push(take);
  }

  // ------------------------------------------------------------ keys
  private key(e: KeyboardEvent) {
    const t = e.target as HTMLElement; if (t?.closest?.('input,textarea,select,[contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key, stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (k === '?') { stop(); document.getElementById('xx-keys') ? document.getElementById('xx-keys')!.remove() : shortcutsPanel(); return; }
    if (k === 'Escape') { for (const id of ['xx-keys', 'xx-pick', 'xx-near', 'xx-power', 'xx-more-menu']) { const el = document.getElementById(id); if (el) { el.remove(); stop(); return; } } if (this.filmRun) { this.stopFilm(); stop(); } return; }
    if (/^[1-8]$/.test(k)) { if (this.preset(k)) stop(); return; }
    const l = k.toLowerCase();
    if (l === 'o') { stop(); this.flythrough(); } else if (l === 'v') { stop(); this.toggle2D(); } else if (l === 'b') { stop(); this.divided(!layer('divided').on); } else if (l === 'g') { stop(); this.nearMe(); } else if (l === 'c') { stop(); if (this.filmRun) this.stopFilm(); else this.film(this.d.tours.current?.id ?? TOURS[0].id); }
    else if (k === ' ' && layer('radar').on && radarLoop.frames.length > 1 && !(t instanceof HTMLButtonElement)) { stop(); radarLoop.setPlaying(!radarLoop.playing); }
  }

  // ------------------------------------------------------------ a tap that hits several things
  private click(e: MouseEvent) {
    if (this.en.rig.wasDrag) return; const r = this.en.canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, hits = this.hitsAt(x, y);
    if (hits.length < 2) return; e.stopImmediatePropagation(); pickList(e.clientX, e.clientY, hits);
  }
  /** Everything drawn within a finger's width of a screen point: glyphs, vehicles, and Berlin's 3D trees and Wall pieces. */
  hitsAt(x: number, y: number): Hit[] {
    const out: (Hit & { d: number })[] = [], seen = new Set<string>(), app = this.d.app;
    const add = (id: string, d: number, name: string, kind: string, color: string, go: () => void) => { if (seen.has(id)) return; seen.add(id); out.push({ id, d, name, kind, color, go }); };
    for (const m of this.d.world.shown as any[]) { const d = Math.hypot(m.sx - x, m.sy - y); if (d < Math.max(16, m.size * 1.6)) add(m.id, d, m.ev?.title ?? m.e?.label ?? m.id, (m.e?.props?.kick as string) ?? m.layer.name, m.layer.color, () => app.select({ t: m.ev ? 'event' : 'entity', id: m.id })); }
    const f: any = this.d.fleet, v = new THREE.Vector3(), W = this.en.canvas.clientWidth, H = this.en.canvas.clientHeight, mpp = this.en.mpp;
    for (const t of f.visible as any[]) { v.set(t.x, t.y + 1.5 * (f.scaleOf?.(t, mpp) ?? 1), t.z).project(this.en.rig.cam); if (v.z >= 1) continue; const d = Math.hypot(((v.x + 1) / 2) * W - x, ((1 - v.y) / 2) * H - y); if (d < 18) { const p = t.e.props; add(t.e.id, d, p.route ? `${p.route}${p.to ? ' to ' + p.to : ''}` : t.e.label, p.modeName ?? layerOfEntity(t.e)?.name ?? t.kind, layerOfEntity(t.e)?.color ?? '#999', () => app.select({ t: 'entity', id: t.e.id })); } }
    const c = this.d.city?.pick(x, y); if (c) { const e = this.live.entities.get(c); if (e) add(c, 6, e.label, (e.props as any).kick ?? 'Berlin', layerOfEntity(e)?.color ?? '#999', () => app.select({ t: 'entity', id: c })); }
    return out.sort((a, b) => a.d - b.d);
  }

  // ------------------------------------------------------------ panels
  nearMe() {
    const go = (lat: number, lon: number, where: string, note: string | null) => {
      const x = toX(lon), z = toZ(lat), rows: NearRow[] = [], dist = (e: Entity) => Math.hypot(toX(e.lon) - x, toZ(e.lat) - z);
      const take = (group: string, want: (e: Entity) => boolean, n: number, sub: (e: Entity) => string, max = 2500) => {
        const l = [...this.live.entities.values()].filter(want).map((e) => ({ e, d: dist(e) })).filter((q) => q.d < max).sort((a, b) => a.d - b.d).slice(0, n);
        for (const { e, d } of l) rows.push({ group, name: e.label, sub: sub(e), d, go: () => { document.getElementById('xx-near')?.remove(); this.d.app.select({ t: 'entity', id: e.id }, true); } });
      };
      const P = (e: Entity) => e.props as any;
      take('Stations', (e) => e.kind === 'station', 3, (e) => (P(e).names ?? P(e).lines ?? []).slice(0, 5).join(' '));
      take('Bikes & scooters', (e) => e.kind === 'bikeshare' && (P(e).bikes ?? 0) > 0, 3, (e) => `${P(e).bikes} ${P(e).unit === 'E-scooters' ? (P(e).bikes === 1 ? 'scooter' : 'scooters') : P(e).bikes === 1 ? 'bike' : 'bikes'}, ${P(e).operator ?? ''}`);
      take('Food & drink, open now', (e) => e.source === 'food' && P(e).food?.open, 4, (e) => P(e).kick ?? '', 1200);
      take('Landmarks', (e) => e.source === 'landmarks' || e.source === 'museums' || e.source === 'viewpoints', 3, (e) => P(e).kick ?? '', 4000);
      take('Berlin Wall', (e) => e.source === 'wall' || e.source === 'wallpieces', 2, (e) => P(e).kick ?? '', 4000);
      take('Markets', (e) => e.source === 'markets', 2, (e) => P(e).kick ?? '', 3000);
      const w = this.live.get<any>('weather'); const wx = w ? [w.tempC != null ? `${Math.round(w.tempC)}°C` : '', w.text ?? w.wx ?? ''].filter(Boolean).join(', ') : null;
      nearPanel(where, note, rows, wx ? `Weather now: ${wx}` : null);
      this.en.rig.flyTo({ x, z, dist: Math.min(this.en.rig.goal.dist, 1800) });
    };
    const centre = (why: string | null) => go(toLat(this.en.rig.goal.z), toLon(this.en.rig.goal.x), 'the map centre', why);
    if (!navigator.geolocation) { centre('This browser can’t share your location, so this shows what’s near the map centre.'); return; }
    this.d.app.say('Finding where you are…');
    navigator.geolocation.getCurrentPosition((p) => { const { latitude: la, longitude: lo } = p.coords; if (la > 52.3 && la < 52.7 && lo > 13.05 && lo < 13.8) go(la, lo, 'you', null); else centre('You seem to be outside Berlin, so this shows what’s near the map centre.'); },
      (er) => centre(er.code === 1 ? 'Location access is off, so this shows what’s near the map centre.' : 'Your location isn’t available right now, so this shows what’s near the map centre.'), { timeout: 7000, maximumAge: 60000 });
  }
  power() { powerPanel(this.live.get<PowerReading>('power')); }
  /** The viewpoints: the layer on, the camera over the city, the list in the tour bar. */
  viewpoints() { const l = layer('viewpoints'); if (!l.on) { l.on = true; saveLayers(); this.d.world.invalidate(); } this.d.app.tour('viewpoints', 0); }
  divided(on: boolean) {
    const l = layer('divided');
    if (on && l.on) { this.en.rig.flyTo(DIVIDED_OVERVIEW, 3); return; }
    l.on = on; saveLayers(); this.d.world.invalidate(); this.syncMore(); // BerlinCity sees the switch: sectors, Wall, the 1953 photos, the overview flight
  }
  tutorial() {
    document.getElementById('xx-more-menu')?.remove(); this.d.app.close();
    const q = (s: string) => () => document.querySelector(s);
    runTutorial([
      { title: 'Welcome to Living Berlin', text: 'Every U-Bahn, S-Bahn, tram, bus, ferry and plane here is real and moving now, placed from the live timetable and its delays. Street cars are simulated.' },
      { title: 'Move around', text: 'Drag to move, right-drag (or two fingers) to turn and tilt, scroll or pinch to zoom. Click a train, a Christmas tree or a Wall piece for its story.', target: () => 'map' },
      { title: 'Search', text: 'Find a station, a line, a street or a place. Stations show their next departures. Press / on a keyboard.', target: q('#b-search, [data-hud="search"]') },
      { title: 'Layers', text: 'Switch the city’s layers: transit, planes, bikes, rain radar, the Berlin Wall, Christmas markets, viewpoints, air quality and more.', target: q('#b-layers, [data-hud="layers"]') },
      { title: 'Places & tours', text: 'Camera views, neighbourhoods and guided walking tours with Wikipedia texts. Keys 1–8 fly to the views.', target: q('#b-places, [data-hud="places"]') },
      { title: 'Light, seasons & history', text: 'Change the time of day, preview snow or summer, and see the city in an earlier year on the map of that time.', target: q('#b-time, [data-hud="time"]') },
      { title: 'More', text: 'Fly-through, ambient mode, a tour as a film, 2D view, north up, Divided Berlin, Near me, the power mix and a link to share this view.', target: q('#b-more, #lb-more') },
      { title: 'That’s it', text: 'Press ? any time for the keyboard shortcuts. Enjoy Berlin.' },
    ]);
  }

  // ------------------------------------------------------------ viewpoint bar: the sun, look from here, face the sunset
  private vpKey = '';
  private renderBar(sel: string | null) {
    const v = this.vp.selected; this.bar.hidden = !v || this.d.app.ambient; if (!v) { this.vpKey = ''; return; }
    const s = nextSunset(Date.now(), v.lat, v.lon), key = v.id + (s ? Math.floor(Date.now() / 60e3) : ''); if (key === this.vpKey) return; this.vpKey = key;
    const e = sel ? this.live.entities.get(sel) : null, sun = (e?.props as any)?.readings?.[0]?.value ?? '';
    this.bar.replaceChildren(...[h('div', { class: 'xx-vpt' }, h('b', {}, v.name), h('span', {}, sun), s ? h('span', {}, `The sun sets toward the ${compass16(s.azimuth)}: follow the golden ray.`) : null),
      h('button', { onclick: () => this.cine(lookFromPose(v)) }, 'Look from here'),
      s ? h('button', { class: 'pri', onclick: () => this.cine(lookFromPose({ ...v, look: s.azimuth })) }, 'Face the sunset') : null,
      h('button', { onclick: () => this.cine(overviewPose(v)) }, 'Overview')].filter((n) => !!n) as HTMLElement[]);
  }

  // ------------------------------------------------------------ the top bar's "More" button and the welcome card
  private mountMore() {
    const rail = document.querySelector('nav.rail'); if (!rail || document.getElementById('lb-more') || document.getElementById('b-more')) return;
    const b = h('button', { class: 'ib', id: 'lb-more', title: 'More: fly-through, tours, 2D, Divided Berlin…  ?', 'aria-label': 'More', 'aria-haspopup': 'menu', onclick: () => this.toggleMore() }, '⋯');
    rail.append(b); this.more = b;
  }
  private syncMore() { if (document.getElementById('xx-more-menu')) { this.toggleMore(); this.toggleMore(); } }
  toggleMore() {
    const old = document.getElementById('xx-more-menu'); if (old) { old.remove(); return; }
    const item = (label: string, keyHint: string, fn: () => void, on = false) => h('button', { role: 'menuitemcheckbox', 'aria-checked': String(on), class: on ? 'on' : '', onclick: () => { m.remove(); fn(); } }, h('span', {}, label), keyHint ? h('kbd', {}, keyHint) : null);
    const T = this.d.tours.tours.filter((t) => t.id !== 'viewpoints');
    const m = h('div', { id: 'xx-more-menu', role: 'menu' },
      h('p', { class: 'xx-q' }, 'Camera'), item('Fly-through', 'O', () => this.flythrough(), this.fly), item('Ambient mode', 'M', () => toggleAmbient(), this.d.app.ambient), item(this.en.rig.goal.tilt > 80 ? '3D view' : '2D view', 'V', () => this.toggle2D(), this.en.rig.goal.tilt > 80), item('North up', 'N', () => northUp()),
      h('div', { class: 'xx-chips' }, ...PRESETS.map((p) => h('button', { title: `${p.name} · ${p.area} (${p.key})`, onclick: () => { m.remove(); this.preset(p.key); } }, `${p.key} ${p.name}`))),
      h('p', { class: 'xx-q' }, 'Tours as films'), ...T.map((t) => item(t.title, '', () => this.film(t.id))), item('Viewpoints & sunset', '', () => this.viewpoints()),
      h('p', { class: 'xx-q' }, 'Berlin'), item('Divided Berlin, 1945–1990', 'B', () => this.divided(!layer('divided').on), layer('divided').on), item('Near me', 'G', () => this.nearMe()), item(`Power grid · ${powerLine(this.live.get<PowerReading>('power'))}`, '', () => this.power()),
      h('p', { class: 'xx-q' }, 'Help'), item('Show me around', '', () => this.tutorial()), item('Keyboard shortcuts', '?', () => shortcutsPanel()), item('Copy a link to this view', '', () => this.share()));
    document.body.append(m);
    const r = this.more?.getBoundingClientRect(); if (r) { m.style.top = `${r.bottom + 8}px`; m.style.right = `${Math.max(8, innerWidth - r.right)}px`; }
    const off = (e: Event) => { if (!m.contains(e.target as Node) && e.target !== this.more) { m.remove(); removeEventListener('pointerdown', off, true); } }; setTimeout(() => addEventListener('pointerdown', off, true), 0);
  }
  /** The engine's one-time welcome card gets a "Show me around" button: the intro tutorial. */
  private hookWelcome() {
    const add = () => { const c = document.querySelector('.card[aria-label="Welcome"] .acts'); if (c && !c.querySelector('.xx-show')) c.append(h('button', { class: 'xx-show', onclick: () => { (c.querySelector('.pri') as HTMLButtonElement | null)?.click(); this.tutorial(); } }, 'Show me around')); return !!c; };
    if (tutorialDone()) return; const mo = new MutationObserver(() => { if (add()) mo.disconnect(); }); mo.observe(document.getElementById('ui') ?? document.body, { childList: true, subtree: true }); setTimeout(() => mo.disconnect(), 60000);
  }
}

/** The camera from a shared link (any of the three forms), for main.ts's first view. */
export const cameraFromHash = (hash: string, viewH: number) => parseCameraHash(hash, viewH);
export { sheet };
