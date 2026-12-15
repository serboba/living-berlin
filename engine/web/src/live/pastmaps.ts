import { cityFetch } from '../berlin/city-files.ts';
import * as THREE from 'three';
import { toLat, toLon, toX, toZ } from '../../../shared/geo.ts';
import { fromUtm33, toUtm33 } from './utm.ts';
import { U } from '../engine/env.ts';

/**
 * Maps and air photographs of earlier years, laid on the ground under today's buildings. A city lists them in
 * /city/past/maps.json (where each covers, which zoom levels it has, who to credit); the tiles themselves stay with their
 * makers and reach the page through the server, /city/past/<id>/<z>/<x>/<y>.png (or .jpg). Only the tiles in view are held.
 */
export interface PastMap { id: string; year: number; name: string; credit: string; /** west, south, east, north */ b: [number, number, number, number]; /** least and greatest zoom */ z: [number, number]; photo: boolean; /** tiles straight from their maker (CORS-enabled): {z}/{x}/{y} or a WMS {bbox-epsg-3857}; without it they come through /city/past/ */ url?: string;
  /** 'utm33': the maker only draws in EPSG:25833, so tiles are squares of that grid ({bbox-epsg-25833}) and z is unused */ grid?: 'utm33' }
/** Where a map's tile is: its own address, or through the city's server. */
export function tileUrl(m: PastMap, key: string) {
  if (m.grid === 'utm33' && m.url) { const [, ss, is, js] = key.split('/'), S = +ss.slice(1), i = +is, j = +js; return m.url.replace('{bbox-epsg-25833}', [i * S, j * S, (i + 1) * S, (j + 1) * S].join(',')); }
  if (!m.url) return `/city/past/${key}.${m.photo ? 'jpg' : 'png'}`;
  const [, zs, xs, ys] = key.split('/'), z = +zs, x = +xs, y = +ys, E = 20037508.342789244, s = (2 * E) / 2 ** z;
  return m.url.replace('{z}', zs).replace('{x}', xs).replace('{y}', ys).replace('{bbox-epsg-3857}', [-E + x * s, E - (y + 1) * s, -E + (x + 1) * s, E - y * s].map((v) => v.toFixed(2)).join(','));
}
const MAX = 40, SEG = 6;
/** UTM tile edges in metres: 256 px each, so 0.5 m to 32 m a pixel */
const UTM_SIZES = [128, 256, 512, 1024, 2048, 4096, 8192];
const utmKey = (m: PastMap, S: number, e: number, n: number) => `${m.id}/u${S}/${Math.floor(e / S)}/${Math.floor(n / S)}`;

export class PastMaps {
  maps: PastMap[] = []; current: PastMap | null = null;
  private group = new THREE.Group(); private tiles = new Map<string, THREE.Mesh>(); // pictures are decoded off the main thread where the browser can, so choosing a map does not make the scene stutter
  private bitmaps = typeof createImageBitmap === 'function' ? new THREE.ImageBitmapLoader().setOptions({ imageOrientation: 'flipY' }) : null; private loader = new THREE.TextureLoader();
  constructor(scene: THREE.Scene, private height: (x: number, z: number) => number, private view: () => { x: number; z: number; mpp: number }) { this.group.renderOrder = 1; scene.add(this.group); }

  async load() { try { const r = await cityFetch('/city/past/maps.json', { priority: 'low' }); if (r.ok) this.maps = ((await r.json()) as { maps: PastMap[] }).maps; } catch { /* a city without them */ } return this.maps.length > 0; }
  /** The maps that cover a place, oldest first. */
  at(x: number, z: number) { const lon = toLon(x), lat = toLat(z); return this.maps.filter((m) => lon >= m.b[0] && lon <= m.b[2] && lat >= m.b[1] && lat <= m.b[3]); }
  show(id: string | null) { this.current = this.maps.find((m) => m.id === id) ?? null; this.applyHide(); this.update(); this.onShow.forEach((f) => f(this.current)); }
  onShow: ((m: PastMap | null) => void)[] = [];
  /** Today's buildings stand over a photograph of a city that looked different; by default they step aside while one is shown. */
  hideToday = (() => { try { return localStorage.getItem('lb.pastHide') !== '0'; } catch { return true; } })();
  setHideToday(v: boolean) { this.hideToday = v; try { localStorage.setItem('lb.pastHide', v ? '1' : '0'); } catch { /* ignore */ } this.applyHide(); }
  /** The buildings' year test hides any building newer than uYear; -1 hides them all (undated ones count as 0). */
  private applyHide() { if (this.current && this.hideToday) U.uYear.value = -1; else if (U.uYear.value < 0) U.uYear.value = 9999; }
  /**
   * The latest map from a year or before that really has a sheet at a place. A map's stated bounds are wider than its
   * sheets, so the nearest few are tried, newest first, by asking for the one tile over the place.
   */
  private sheets = new Map<string, Promise<boolean>>();
  async best(x: number, z: number, year: number): Promise<PastMap | null> {
    const lon = toLon(x), lat = toLat(z);
    for (const m of this.at(x, z).filter((q) => q.year <= year).reverse().slice(0, 6)) {
      const zz = Math.min(m.z[1], Math.max(m.z[0], 16)), n = 2 ** zz, k = m.grid === 'utm33' ? utmKey(m, 256, ...toUtm33(lon, lat)) : `${m.id}/${zz}/${Math.floor(((lon + 180) / 360) * n)}/${Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)}`;
      let c = this.sheets.get(k); if (!c) this.sheets.set(k, (c = fetch(tileUrl(m, k)).then((r) => r.ok, () => false)));
      if (await c) return m;
    }
    return null;
  }

  /** Keep the tiles under the view, at the detail the view can use. Called a few times a second. */
  update() {
    const m = this.current, want = new Set<string>();
    if (m?.grid === 'utm33') {
      const v = this.view(), [e, nn] = toUtm33(toLon(v.x), toLat(v.z)), R = Math.min(Math.max(v.mpp * 1100, 250), 9000);
      const [bw, bs] = toUtm33(m.b[0], m.b[1]), [be, bn] = toUtm33(m.b[2], m.b[3]);
      // the finest squares whose pixels are no smaller than the view's, then coarser until few enough cover the view
      let k = UTM_SIZES.findIndex((S) => S / 256 >= v.mpp * 0.8); if (k < 0) k = UTM_SIZES.length - 1;
      for (; k < UTM_SIZES.length; k++) {
        const S = UTM_SIZES[k], i0 = Math.floor(Math.max(e - R, bw - 2000) / S), i1 = Math.floor(Math.min(e + R, be + 2000) / S), j0 = Math.floor(Math.max(nn - R, bs - 2000) / S), j1 = Math.floor(Math.min(nn + R, bn + 2000) / S);
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX && k < UTM_SIZES.length - 1) continue;
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) want.add(`${m.id}/u${S}/${i}/${j}`);
        break;
      }
    } else if (m) {
      const v = this.view(), lat = toLat(v.z), lon = toLon(v.x), R = Math.min(Math.max(v.mpp * 1100, 250), 9000);
      let z = Math.min(m.z[1], Math.max(m.z[0], Math.floor(Math.log2((156543.03 * Math.cos((lat * Math.PI) / 180)) / Math.max(v.mpp, 0.05))))), range = [0, 0, 0, 0];
      const dLat = R / 111132, dLon = R / (111320 * Math.cos((lat * Math.PI) / 180));
      for (; ; z--) {
        const n = 2 ** z, tx = (l: number) => Math.floor(((l + 180) / 360) * n), ty = (l: number) => Math.floor(((1 - Math.asinh(Math.tan((l * Math.PI) / 180)) / Math.PI) / 2) * n);
        range = [tx(Math.max(lon - dLon, m.b[0])), ty(Math.min(lat + dLat, m.b[3])), tx(Math.min(lon + dLon, m.b[2])), ty(Math.max(lat - dLat, m.b[1]))];
        if ((range[2] - range[0] + 1) * (range[3] - range[1] + 1) <= MAX || z <= m.z[0]) break;
      }
      if ((range[2] - range[0] + 1) * (range[3] - range[1] + 1) <= MAX) for (let x = range[0]; x <= range[2]; x++) for (let y = range[1]; y <= range[3]; y++) want.add(`${m.id}/${z}/${x}/${y}`);
    }
    for (const [k, o] of this.tiles) if (!want.has(k)) { this.group.remove(o); o.geometry.dispose(); const mat = o.material as THREE.MeshBasicMaterial; (mat.map?.image as ImageBitmap | undefined)?.close?.(); mat.map?.dispose(); mat.dispose(); this.tiles.delete(k); }
    for (const k of want) if (!this.tiles.has(k)) this.add(k);
  }

  private add(key: string) {
    const [, zs, xs, ys] = key.split('/'), z = +zs, x = +xs, y = +ys, n = 2 ** z, P: number[] = [], U: number[] = [], I: number[] = [], utm = zs.startsWith('u'), S = utm ? +zs.slice(1) : 0;
    for (let j = 0; j <= SEG; j++) for (let i = 0; i <= SEG; i++) {
      // a UTM square: row j runs from its north edge down, as the picture does
      if (utm) { const [lo, la] = fromUtm33((x + i / SEG) * S, (y + 1 - j / SEG) * S), wx = toX(lo), wz = toZ(la); P.push(wx, this.height(wx, wz) + 0.6, wz); U.push(i / SEG, 1 - j / SEG); continue; }
      const lon = ((x + i / SEG) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + j / SEG)) / n))) * 180) / Math.PI, wx = toX(lon), wz = toZ(lat);
      P.push(wx, this.height(wx, wz) + 0.6, wz); U.push(i / SEG, 1 - j / SEG);
    }
    for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) { const a = j * (SEG + 1) + i, b = a + 1, c = a + SEG + 1, d = c + 1; I.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2)); g.setIndex(I);
    // drawn just over the ground and under everything standing on it
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40 }), mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 1; mesh.frustumCulled = false;
    this.tiles.set(key, mesh); this.group.add(mesh);
    const url = this.current ? tileUrl(this.current, key) : `/city/past/${key}.png`, use = (t: THREE.Texture) => { if (this.tiles.get(key) !== mesh) { t.dispose(); (t.image as ImageBitmap)?.close?.(); return; } t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.needsUpdate = true; mat.map = t; mat.opacity = 0.95; mat.needsUpdate = true; }, none = () => { /* no tile here: the ground shows through */ };
    if (this.bitmaps) this.bitmaps.load(url, (bmp) => { const t = new THREE.Texture(bmp as unknown as HTMLImageElement); t.flipY = false; use(t); }, undefined, none); else this.loader.load(url, use, undefined, none);
  }
}
