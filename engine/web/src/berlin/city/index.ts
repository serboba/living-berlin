// Living Berlin's city content in the engine: the Christmas and weekly markets, the Berlin Wall (course, surviving
// pieces, Divided Berlin with the 1953 aerial photos), labels for them, and the guided tours. The adapters in
// ../adapters/{markets,landmarks,wall,food}*.ts turn the Worker's feeds into entities (cards, search, glyphs); this
// draws what an entity glyph cannot: 3D trees and Wall elements, the glowing course, the sector fills.
// One instance, made by main.ts once the App exists. It follows the layer switches every frame (no hook needed), picks
// its own 3D things on click (after main.ts's own handler) and keeps the selected one highlighted.
import { toX, toZ } from '../../../../shared/geo.ts';
import type { Engine } from '../../engine/engine.ts';
import { layer, saveLayers } from '../../live/layers.ts';
import type { PastMap, PastMaps } from '../../live/pastmaps.ts';
import type { Live } from '../../live/store.ts';
import type { Tours } from '../../live/tours.ts';
import type { World } from '../../live/world.ts';
import type { Fleet } from '../../live/fleet.ts';
import type { App } from '../../ui/app.ts';
import type { Clock } from '../../ui/clock.ts';
import type { Labels, Place } from '../../ui/labels.ts';
import { cityData, onCityData } from './data.ts';
import { Markets3D } from './markets3d.ts';
import { Sectors3D } from './sectors3d.ts';
import { berlinTours } from './tours.ts';
import { Wall3D } from './wall3d.ts';
import { installTransitMap } from '../transit/map.ts';

/** Geoportal Berlin's aerial photographs of 1953 (WMS, dl-de/zero-2.0), loaded straight from gdi.berlin.de as 256 px tiles. */
export const AERIAL_1953: PastMap = {
  id: 'aerial-1953', year: 1953, name: 'Aerial photographs of Berlin, 1953 (Luftbilder 1953, 1:22 000)', credit: 'Geoportal Berlin, dl-de/zero-2.0', b: [13.02, 52.31, 13.79, 52.69], z: [12, 18], photo: true,
  url: 'https://gdi.berlin.de/services/wms/luftbild_1953_22?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=c_luftbilder_1953_22_raster&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg',
};
/** 1928 and 1938, the same series at 1:4 000. Their WMS only draws in EPSG:25833, so the tiles are cut in that grid. 1938
 * covers parts of the city only (not Mitte), so it comes as transparent PNG: where it has no photo, today's ground shows. */
const WMS = (y: string, fmt: string) => `https://gdi.berlin.de/services/wms/luftbild_${y}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=c_luftbilder_${y}_raster&STYLES=&CRS=EPSG:25833&BBOX={bbox-epsg-25833}&WIDTH=256&HEIGHT=256&FORMAT=${fmt}`;
export const AERIAL_1928: PastMap = { id: 'aerial-1928', year: 1928, name: 'Aerial photographs of Berlin, 1928 (Luftbilder 1928, 1:4 000)', credit: 'Geoportal Berlin, dl-de/zero-2.0', b: [13.05, 52.33, 13.77, 52.69], z: [12, 18], photo: true, grid: 'utm33', url: WMS('1928_04', 'image/jpeg') };
export const AERIAL_1938: PastMap = { id: 'aerial-1938', year: 1938, name: 'Aerial photographs of parts of Berlin, 1938 (Luftbilder 1938, 1:4 000)', credit: 'Geoportal Berlin, dl-de/zero-2.0', b: [13.05, 52.33, 13.77, 52.69], z: [12, 18], photo: true, grid: 'utm33', url: WMS('1938_04', 'image/png&TRANSPARENT=true') };
/** Oldest first: what the time-travel chips offer. */
export const AERIALS = [AERIAL_1928, AERIAL_1938, AERIAL_1953];
/** The whole divided city, for the Divided Berlin view. */
const OVERVIEW = { x: toX(13.4), z: toZ(52.505), dist: 30000, az: 0, tilt: 38 };

export class BerlinCity {
  markets: Markets3D; wall: Wall3D; sectors: Sectors3D;
  private divided: boolean | null = null; private saved: { wall: boolean; pieces: boolean; past: string | null } | null = null; private ownTours = false;
  constructor(private en: Engine, private live: Live, clock: Clock, private o: { app: App; world: World; fleet: Fleet; past: PastMaps; tours: Tours; labels: Labels }) {
    this.markets = new Markets3D(en, () => clock.lightTime()); this.wall = new Wall3D(en); this.sectors = new Sectors3D(en);
    this.addAerial();
    // the transit network: coloured lines, badges, U/S stations, focus views (../transit/map.ts)
    installTransitMap(en, live, o.fleet, o.world, o.app, o.labels);
    const take = (k: keyof typeof cityData) => {
      if (k === 'markets' && cityData.markets) { this.markets.setData(cityData.markets); this.labelMarkets(); }
      if (k === 'wall' && cityData.wall) { this.wall.setData(cityData.wall); if (cityData.wall.divided) this.sectors.setData(cityData.wall.divided); this.labelSectors(); }
      if (k === 'tours' && (this.ownTours || !o.tours.tours.length)) { o.tours.tours = berlinTours(cityData.tours); this.ownTours = true; }
    };
    onCityData(take); for (const k of Object.keys(cityData) as (keyof typeof cityData)[]) take(k);
    // the tours work even before (or without) their texts arrive
    setTimeout(() => { if (!o.tours.tours.length) { o.tours.tours = berlinTours(cityData.tours); this.ownTours = true; } }, 4000);
    en.onFrame.push(() => this.update());
    // after main.ts's own pointer handlers, so a click on a tree wins over the building or ground behind it
    setTimeout(() => this.listen(), 0);
    setTimeout(() => { const lb = (window as any).lb; if (lb) lb.city = this; }, 0);
  }

  /** The air photographs join the engine's "ground in the past" list (a baked /city/past/maps.json, which Berlin has not, would replace the array). */
  private addAerial() { const l = this.o.past.maps; for (const m of AERIALS) if (!l.some((q) => q.id === m.id)) l.push(m); l.sort((a, b) => a.year - b.year); }
  private frames = 0;
  private update() {
    if (++this.frames % 60 === 0) this.addAerial();
    const app = this.o.app, sel = app.sel?.t === 'entity' ? app.sel.id : null;
    const mk = layer('markets').on, wl = layer('wall').on, wp = layer('wallpieces').on, dv = layer('divided').on;
    if (this.markets.on !== mk) { this.markets.on = mk; this.labelMarkets(); }
    this.wall.course.visible = wl; this.wall.pieces.visible = wp;
    if (this.divided !== dv) this.dividedView(dv);
    this.markets.setSelected(sel); this.wall.setSelected(sel);
    this.markets.update(); this.wall.update();
  }

  /** Divided Berlin: sectors and crossings with the Wall's course, its surviving pieces and the city of 1953 on the ground. */
  private dividedView(on: boolean) {
    const first = this.divided === null; this.divided = on; this.sectors.group.visible = on; this.labelSectors();
    if (first && !on) return; const past = this.o.past, wall = layer('wall'), pieces = layer('wallpieces');
    if (on) {
      this.saved = { wall: wall.on, pieces: pieces.on, past: past.current?.id ?? null }; wall.on = pieces.on = true;
      if (!past.current) past.show(AERIAL_1953.id);
      if (!first) { this.en.rig.flyTo(OVERVIEW, 3.5); this.o.app.say('Divided Berlin, 1945–1990'); }
    } else if (this.saved) {
      wall.on = this.saved.wall; pieces.on = this.saved.pieces; if (past.current?.id === AERIAL_1953.id && this.saved.past !== AERIAL_1953.id) past.show(this.saved.past); this.saved = null;
    }
    saveLayers(); this.o.world.invalidate();
  }

  // ---- labels: market names over the trees, sector names over the sectors
  private marketLabels: Place[] = []; private sectorLabels: Place[] = [];
  private labelMarkets() {
    const d = cityData.markets, L: Place[] = [];
    if (d && layer('markets').on) for (const m of d.markets) if (m.kind === 'xmas' && m.from && m.to) { const x = toX(m.lon), z = toZ(m.lat); L.push({ n: m.name.length > 38 ? m.name.slice(0, 36) + '…' : m.name, x, z, rank: 38, cls: 'mark xmas', lo: 0, hi: 2.4, pad: 56 }); }
    this.marketLabels = L; this.pushLabels();
  }
  private labelSectors() {
    const v = cityData.wall?.divided, L: Place[] = [];
    if (v && this.divided) for (const s of v.sectors) L.push({ n: s.label, x: toX(s.at[0]), z: toZ(s.at[1]), rank: 3, cls: 'city sector', lo: 4, hi: 90, pad: 30 });
    this.sectorLabels = L; this.pushLabels();
  }
  private pushLabels() { this.o.labels.add('berlin-city', [...this.sectorLabels, ...this.marketLabels]); }

  /** The 3D thing under a screen point: a Christmas tree or beacon, a Wall piece, or the course line. */
  pick(x: number, y: number): string | null {
    const W = this.en.canvas.clientWidth, H = this.en.canvas.clientHeight, a = this.markets.pick(x, y, W, H), b = this.wall.pick(x, y, W, H);
    const best = a && b ? (a.d <= b.d ? a : b) : a ?? b; if (best && this.live.entities.has(best.id)) return best.id;
    if (this.wall.nearCourse(x, y, W, H, cityData.wall) != null && this.live.entities.has('wall:course')) return 'wall:course';
    return null;
  }
  private vehicle(x: number, y: number) { return !!this.o.fleet.pick(x, y, this.en.rig.cam, this.en.canvas.clientWidth, this.en.canvas.clientHeight); }
  private listen() {
    const c = this.en.canvas, at = (e: MouseEvent) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; }; let t = 0;
    c.addEventListener('pointermove', (e) => { if (e.buttons || performance.now() - t < 60) return; t = performance.now(); const [x, y] = at(e); if (this.o.world.pick(x, y) || this.vehicle(x, y)) return; const W = c.clientWidth, H = c.clientHeight, m = this.markets.pick(x, y, W, H) ?? this.wall.pick(x, y, W, H); if (m) { c.classList.add('hit'); c.title = this.live.entities.get(m.id)?.label ?? ''; } });
    c.addEventListener('click', (e) => { if (this.en.rig.wasDrag) return; const [x, y] = at(e); if (this.o.world.pick(x, y) || this.vehicle(x, y)) return; const id = this.pick(x, y); if (id) this.o.app.select({ t: 'entity', id }); });
  }
}
