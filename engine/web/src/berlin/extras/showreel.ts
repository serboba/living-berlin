// Cinema mode: one button plays a narrated, hands-free tour of what Living Berlin shows. Each scene flies the camera to
// a shot, switches the layers, network view, historic map or light it is about, and puts a title and a line of text
// on screen. The interface is hidden so the screen can be recorded as it is. Esc (or the Stop button) ends it, and the
// visitor's own layers, network view, map and light come back.
// Scenes that need something live (a train to ride along with, a plane, a Christmas market) look for it when they
// start and are skipped when there is none. Pure scene data is in SCENES; the player is the Showreel class.
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Engine } from '../../engine/engine.ts';
import { LAYERS, saveLayers } from '../../live/layers.ts';
import type { Live } from '../../live/store.ts';
import type { Fleet, Track } from '../../live/fleet.ts';
import type { PastMaps } from '../../live/pastmaps.ts';
import type { App } from '../../ui/app.ts';
import type { Clock } from '../../ui/clock.ts';
import { h } from '../../ui/dom.ts';
import { focus, type FocusId } from '../transit/focus.ts';
import { AIR } from '../../engine/sky.ts';
import { flightPose, flightSeconds, holdPose, hopFor, type CamPose } from './cine.ts';

/** Pace of the film: holds and flights are scaled by these (1 = the scene's own length). */
const HOLD = 0.62, FLY = 0.65;
/** Icons that help when exploring but clutter a film: off for the whole tour (a scene may switch one back on). */
const CLUTTER = ['clouds', 'wall', 'wallpieces', 'divided', 'markets', 'ev', 'roads', 'construction', 'landmarks', 'museums', 'viewpoints', 'food', 'buoys', 'sky', 'weatheralerts', 'air-sensors', 'bikes', 'zones'];
const P = (lon: number, lat: number, dist: number, az: number, tilt: number): CamPose => ({ x: toX(lon), z: toZ(lat), dist, az, tilt });

export interface ReelDeps { en: Engine; live: Live; fleet: Fleet; app: App; clock: Clock; past: () => PastMaps | undefined; layersChanged: () => void }

/** What a scene sets: layers on or off, the network view, a historic map, the light hour. Unset means "as before". */
interface Look { /** let the real weather's haze and fog show (off by default: clear air) */ weather?: boolean; on?: string[]; off?: string[]; focus?: FocusId; past?: string | null; light?: number | null; trails?: boolean }
export interface Scene {
  title: string; text: string | ((c: Ctx) => string);
  /** the camera shot, or a function that finds one (null skips the scene) */
  shot: CamPose | ((c: Ctx) => CamPose | null);
  hold: number; orbit?: number; look?: Look;
  /** ride along with a vehicle: its id and the follow frame */
  follow?: (c: Ctx) => { id: string; dist: number; tilt: number } | null;
}
interface Ctx { d: ReelDeps; pick?: Track; place?: { label: string; lon: number; lat: number; props: any } }

const near = (t: { x: number; z: number }, r: number) => Math.hypot(t.x, t.z) < r;
const pickTrack = (c: Ctx, ok: (t: Track) => boolean) => {
  const l = [...c.d.fleet.tracks.values()].filter(ok); if (!l.length) return null;
  // the one nearest the middle of the city, so the ride passes something worth seeing
  l.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)); c.pick = l[Math.floor(Math.random() * Math.min(5, l.length))]; return c.pick;
};
const lineName = (t: Track | undefined) => { const p = (t?.e.props ?? {}) as any, n = p.line ?? p.route; return n ? `${/^\d/.test(n) ? 'Tram ' + n : n}${p.to ? ' to ' + p.to : ''}` : 'A train'; };
/** HEISSA HOLZMARKT → Heissa Holzmarkt */
const tidy = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : s);
/** "Right now 412 trains are running" (or how quiet the night is) for a mode, from the live fleet. */
const running = (c: Ctx, mode: string, noun: string) => {
  let n = 0; for (const t of c.d.fleet.tracks.values()) if (t.e.props.mode === mode) n++;
  const h = new Date().toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hour12: false }), night = +h < 5;
  return n ? `Right now ${n} ${noun}${n === 1 ? ' is' : 's are'} running${night ? ' (it is night in Berlin)' : ''}` : `No ${noun}s are running at this hour`;
};
const rail = (t: Track) => (t.kind === 'subway' || t.kind === 'lightrail') && t.u !== 1;

export const SCENES: Scene[] = [
  { title: 'Living Berlin', text: 'A live 3D model of the city. Every train, tram, bus and plane you will see is real, moving where it is right now.', shot: P(13.404, 52.507, 26000, 352, 40), hold: 8, orbit: 0.6, look: { focus: 'all', past: null, light: null, off: CLUTTER } },
  { title: 'Alexanderplatz', text: 'The Fernsehturm, 368 m, built by East Berlin in 1969. The buildings come from Berlin’s official 3D city model.', shot: P(13.4094, 52.5208, 1900, 32, 12), hold: 9, orbit: 1.6 },
  { title: 'U-Bahn', text: (c) => `Nine lines, 175 stations. ${running(c, 'ubahn', 'train')}, each placed from the VBB timetable and its live delay.`, shot: P(13.39, 52.508, 12500, 0, 50), hold: 9, orbit: 0.8, look: { focus: 'ubahn' } },
  { title: 'S-Bahn', text: (c) => `The Ring around the centre and the Stadtbahn straight through it. ${running(c, 'sbahn', 'train')}.`, shot: P(13.40, 52.51, 15000, 15, 50), hold: 8, orbit: 0.8, look: { focus: 'sbahn' } },
  { title: 'Trams', text: (c) => `Almost all in the East: West Berlin tore its trams out. ${running(c, 'tram', 'tram')}.`, shot: P(13.44, 52.53, 11000, 20, 50), hold: 8, orbit: 0.8, look: { focus: 'tram' } },
  { title: 'Buses', text: (c) => `Around 150 lines reach where the rails do not. ${running(c, 'bus', 'bus')}.`, shot: P(13.38, 52.505, 12000, 10, 48), hold: 7, orbit: 0.8, look: { focus: 'bus' } },
  {
    title: 'Riding along', text: (c) => `${lineName(c.pick)}, live. Its line colour, the stops ahead and its delay are in the card when you click any vehicle.`,
    shot: (c) => { const t = pickTrack(c, (t) => rail(t) && near(t, 5000)); return t ? { x: t.x, z: t.z, dist: 700, az: t.hd + 40, tilt: 26 } : null; },
    follow: (c) => (c.pick ? { id: c.pick.e.id, dist: 520, tilt: 22 } : null), hold: 14, look: { focus: 'all', trails: true },
  },
  { title: 'Brandenburger Tor', text: 'Pariser Platz, Unter den Linden behind it. From 1961 to 1989 the Wall ran just west of the gate.', shot: P(13.3777, 52.5163, 650, 84, 22), hold: 9, orbit: 2, look: { trails: false, on: ['wall'] } },
  { title: 'Museum Island', text: 'Five museums between two arms of the Spree, and the Berliner Dom.', shot: P(13.3985, 52.5195, 1500, 200, 46), hold: 7, orbit: 1 },
  { title: 'Time travel: 1928', text: 'Aerial photographs from the Geoportal Berlin, laid on the ground. Today’s buildings are hidden.', shot: P(13.3985, 52.5195, 1500, 200, 52), hold: 9, orbit: 1, look: { past: 'aerial-1928' } },
  { title: '1953', text: 'Eight years after the war: the Schloss is a ruin, soon to be blown up by the GDR.', shot: P(13.3985, 52.5195, 1500, 220, 52), hold: 8, orbit: 1, look: { past: 'aerial-1953' } },
  { title: 'Today', text: 'Back to the present, with the rebuilt Schloss as the Humboldt Forum.', shot: P(13.3985, 52.5195, 1400, 240, 40), hold: 6, orbit: 1.2, look: { past: null } },
  { title: 'Potsdamer Platz', text: 'No man’s land until 1989, rebuilt in the 1990s. The line on the ground marks where the Wall stood.', shot: P(13.3759, 52.5094, 900, 322, 26), hold: 9, orbit: 1.8, look: { on: ['wall', 'wallpieces'] } },
  { title: 'Divided Berlin', text: 'The four sectors, 1945 to 1990. West Berlin was an island inside the GDR.', shot: P(13.4, 52.505, 30000, 0, 40), hold: 10, orbit: 0.4, look: { on: ['divided', 'wall'] } },
  { title: 'East Side Gallery', text: '1.3 km of the Wall along the Spree, painted by artists from all over the world in 1990.', shot: P(13.4396, 52.5050, 800, 120, 24), hold: 9, orbit: 1.6, look: { on: ['wallpieces'] } },
  { title: 'Oberbaumbrücke', text: 'Kreuzberg meets Friedrichshain; the U1 crosses the river on the upper deck.', shot: P(13.4456, 52.5018, 700, 122, 26), hold: 8, orbit: 1.6 },
  {
    title: 'Christmas markets', text: (c) => `${c.place?.label ?? 'A Christmas market'}: the city’s Christmas and weekly markets, with their opening hours.`,
    shot: (c) => {
      const l = [...c.d.live.entities.values()].filter((e) => e.source === 'markets' && /weihnacht|christmas|winter/i.test(`${e.label} ${JSON.stringify(e.props ?? {})}`)).filter((e) => near({ x: toX(e.lon), z: toZ(e.lat) }, 6000));
      const e = l[Math.floor(Math.random() * l.length)]; if (!e) return null; c.place = { label: tidy(e.label), lon: e.lon, lat: e.lat, props: e.props };
      return P(e.lon, e.lat, 600, 30, 28);
    }, hold: 8, orbit: 2, look: { on: ['markets'] },
  },
  { title: 'EV charging', text: 'About 2,000 public charging stations from OpenStreetMap. The bigger glows are fast chargers, 50 kW and up.', shot: P(13.40, 52.505, 9000, 20, 42), hold: 7, orbit: 0.8, look: { on: ['ev'] } },
  { title: 'Tempelhofer Feld', text: 'The airport of the Berlin Airlift, closed in 2008 and left open as a park.', shot: P(13.4015, 52.4738, 4200, 348, 34), hold: 8, orbit: 1, look: {} },
  {
    title: 'Planes', text: (c) => { const p = (c.pick?.e.props ?? {}) as any; return `${c.pick?.e.label ?? 'A plane'}${p.typeName ? ', ' + p.typeName : ''}${p.from && p.to ? `, ${p.from} to ${p.to}` : ''}: at its real height, from adsb.lol.`; },
    shot: (c) => { const t = pickTrack(c, (t) => t.kind === 'aircraft' && t.y > 30 && t.y < 2500 && near(t, 25000)); return t ? { x: t.x, z: t.z, dist: 1600, az: t.hd + 35, tilt: 18 } : null; },
    follow: (c) => (c.pick ? { id: c.pick.e.id, dist: 1300, tilt: 16 } : null), hold: 11,
  },
  { title: 'Weather', text: 'Clouds from the DWD ICON forecast and the rain radar of the last two hours, updated every five minutes.', shot: P(13.4, 52.5, 42000, 0, 30), hold: 9, orbit: 0.6, look: { on: ['radar', 'clouds'], weather: true } },
  { title: 'Night', text: 'The sun, the light and the sky follow the real time of day. Here is Mitte after dark.', shot: (c) => (c.d.en.night > 0.5 ? null : P(13.401, 52.516, 3200, 250, 22)), hold: 9, orbit: 1.2, look: { light: 20.5 } },
  { title: 'Living Berlin', text: 'living-berlin.pages.dev · open data from VBB, DWD, Geoportal Berlin, adsb.lol, nextbike and OpenStreetMap.', shot: P(13.404, 52.507, 24000, 10, 38), hold: 10, orbit: 0.6, look: { light: null } },
];

/** The state at scene i: every look up to it, in order (so a jump lands on the same state as playing through). */
function lookAt(i: number): Look {
  const out: Look = {};
  for (const sc of SCENES.slice(0, i + 1)) { const l = sc.look; if (!l) continue; for (const k of ['focus', 'past', 'light', 'trails'] as const) if (l[k] !== undefined) (out as any)[k] = l[k]; }
  // layers are the scene's own: the clutter is off, and a scene switches on only what it is about
  const own = SCENES[i]?.look; out.on = own?.on ?? []; out.off = [...CLUTTER.filter((x) => !out.on!.includes(x)), ...(own?.off ?? [])]; out.weather = !!own?.weather; return out;
}

interface Saved { layers: Record<string, boolean>; focus: FocusId; past: string | null; light: number | null; trails: boolean }

let R: Showreel | null = null;
/** Start (or stop) cinema mode; the HUD's More menu and the K key call this. */
export const toggleShowreel = () => { if (!R) return; if (R.playing) R.stop(); else R.start(); };

export class Showreel {
  private run: { i: number; ctx: Ctx; phase: 'fly' | 'hold'; t: number; T: number; a: CamPose; b: CamPose; hop: number; hold: number; orbit: number; followed: boolean } | null = null;
  private saved: Saved | null = null;
  private box = h('div', { id: 'xx-cinema', 'aria-live': 'polite' }, h('div', { class: 'cin-t' }), h('div', { class: 'cin-s' }));
  private bar = h('div', { id: 'xx-cinema-bar' }, h('i'));
  private ctl = h('div', { id: 'xx-cinema-ctl' }, h('button', { type: 'button', onclick: () => this.stop() }, 'Stop  Esc'));
  constructor(private d: ReelDeps) {
    R = this; setTimeout(() => { const lb = (window as any).lb; if (lb) lb.reel = this; }, 0);
    document.body.append(this.box, this.bar, this.ctl);
    d.en.onFrame.push((dt) => this.frame(dt));
    addEventListener('keydown', (e) => { const tg = e.target as HTMLElement; if (!this.run && !tg?.closest?.('input,textarea,select,[contenteditable=true]') && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopImmediatePropagation(); this.start(); return; } if (this.run && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); this.stop(); } if (this.run && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); e.stopImmediatePropagation(); this.go(this.run.i + (e.key === 'ArrowRight' ? 1 : -1)); } }, true);
    // the control fades away while the mouse is still, so it is not in the recording
    let t: any; addEventListener('pointermove', () => { if (!this.run) return; this.ctl.classList.add('on'); clearTimeout(t); t = setTimeout(() => this.ctl.classList.remove('on'), 1800); });
  }
  get playing() { return !!this.run; }
  /** For recording: a fixed light hour in place of the real one (null: the real time of day), and scenes to leave out by title. */
  dayLight: number | null = null; skip = new Set<string>();
  get scene() { return this.run ? this.run.i : -1; }

  start() {
    if (this.run) return; const d = this.d;
    if (d.app.ambient) d.app.setAmbient(false); d.app.close(); d.app.select(null); document.getElementById('tourbar')?.remove();
    this.saved = { layers: Object.fromEntries(LAYERS.map((l) => [l.id, l.on])), focus: focus.get(), past: d.past()?.current?.id ?? null, light: d.clock.lightOffset, trails: d.fleet.trails };
    document.body.classList.add('xx-cinema-on');
    const prev = d.en.rig.onUser; d.en.rig.onUser = () => { prev?.(); if (this.run) this.stop(); };
    // while the film shows one network, the other modes' vehicles are hidden, not greyed: only the network shines
    const show = d.fleet.show; d.fleet.show = (t) => show(t) && !(focus.get() !== 'all' && t.e.source === 'transit' && d.fleet.dim(t));
    this.restoreUser = () => { d.en.rig.onUser = prev; d.fleet.show = show; };
    this.go(0);
  }
  private restoreUser = () => {};

  stop() {
    if (!this.run) return; const d = this.d, s = this.saved; this.run = null; this.restoreUser();
    AIR.clear = false; d.en.rig.stopFollow(); d.en.rig.drift = 0; document.body.classList.remove('xx-cinema-on'); this.box.classList.remove('on');
    if (s) { for (const l of LAYERS) if (l.id in s.layers) l.on = s.layers[l.id]; saveLayers(); d.layersChanged(); focus.set(s.focus); d.past()?.show(s.past); d.clock.setLight(s.light); d.fleet.trails = s.trails; }
    this.saved = null; d.app.say('Cinema mode ended');
  }

  /** Jump to a scene (the arrow keys step through them). */
  go(i: number) {
    const d = this.d, rig = d.en.rig; i = Math.max(0, i);
    for (; i < SCENES.length; i++) {
      const sc = SCENES[i], ctx: Ctx = { d }; if (this.skip.has(sc.title)) continue; const b = typeof sc.shot === 'function' ? sc.shot(ctx) : sc.shot; if (!b) continue;
      rig.stopFollow(); rig.drift = 0; this.apply(lookAt(i));
      const a = { ...rig.pose } as CamPose, T = i === 0 && !this.run ? 3 : Math.max(1.8, flightSeconds(a, b) * FLY);
      this.run = { i, ctx, phase: 'fly', t: 0, T, a, b, hop: hopFor(a, b), hold: sc.hold * HOLD, orbit: sc.orbit ?? 0, followed: false };
      this.caption(sc.title, typeof sc.text === 'function' ? sc.text(ctx) : sc.text);
      return;
    }
    this.stop();
  }

  private apply(l: Look) {
    const d = this.d, base = this.saved?.layers ?? {}; let ch = false;
    // start from the visitor's own layers, then switch what the film needs
    const want = new Map(LAYERS.map((q) => [q.id, base[q.id] ?? q.on]));
    for (const id of l.on ?? []) want.set(id, true); for (const id of l.off ?? []) want.set(id, false);
    for (const q of LAYERS) { const w = want.get(q.id)!; if (q.on !== w) { q.on = w; ch = true; } }
    if (ch) d.layersChanged();
    if (l.focus) focus.set(l.focus);
    if (l.past !== undefined) d.past()?.show(l.past);
    if (l.light !== undefined) d.clock.setLight(l.light ?? this.dayLight);
    if (l.trails !== undefined) d.fleet.trails = l.trails;
    AIR.clear = !l.weather;
  }

  private caption(title: string, text: string) {
    const [t, s] = [this.box.firstElementChild as HTMLElement, this.box.lastElementChild as HTMLElement];
    this.box.classList.remove('on');
    setTimeout(() => { if (!this.run) return; t.textContent = title; s.textContent = text; this.box.classList.add('on'); }, 350);
  }

  private frame(dt: number) {
    const r = this.run; if (!r) return; const rig = this.d.en.rig, sc = SCENES[r.i];
    r.t += dt;
    if (r.phase === 'fly') {
      // a vehicle keeps moving while we fly to it: aim at where it is now
      const tk = sc.follow && r.ctx.pick ? this.d.fleet.tracks.get(r.ctx.pick.e.id) : null; if (tk) { r.b.x = tk.x; r.b.z = tk.z; }
      rig.snap(flightPose(r.a, r.b, Math.min(1, r.t / r.T), r.hop));
      if (r.t >= r.T) { r.phase = 'hold'; r.t = 0; const f = sc.follow?.(r.ctx); if (f && this.d.fleet.tracks.has(f.id)) { rig.startFollow(() => this.d.fleet.pos(f.id)); rig.goal.dist = f.dist; rig.goal.tilt = f.tilt; rig.drift = 1.4; r.followed = true; } }
    } else {
      if (!r.followed) rig.snap(holdPose(r.b, r.t, r.hold, r.orbit));
      else if (!rig.follow) r.followed = false; // the vehicle ended its trip: hold where we are
      if (r.t >= r.hold) { this.go(r.i + 1); return; }
    }
    const done = SCENES.slice(0, r.i).reduce((s, q) => s + q.hold * HOLD + 3.5, 0) + (r.phase === 'hold' ? r.t + 3.5 : (r.t / r.T) * 3.5), all = SCENES.reduce((s, q) => s + q.hold * HOLD + 3.5, 0);
    (this.bar.firstElementChild as HTMLElement).style.width = `${Math.min(100, (done / all) * 100).toFixed(2)}%`;
  }
}
