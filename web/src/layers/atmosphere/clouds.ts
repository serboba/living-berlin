// The cloud field: deterministic candidate clouds in a wrapping tile around the camera, shown where the model
// coverage says so, drifting with the real wind. Altitudes are compressed relative to the camera (in octaves, so
// clouds behave like world objects while you pan and only cross-fade between scales while you zoom) and clouds
// near the camera fade out: the city stays readable and the clouds collect towards the horizon, like a game camera.
import { IconLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import { iconMapping, mulberry32, paintAtlas, Sprite, type CloudTint } from './sprites.ts';
import { toLonLat, type Cam } from './camera.ts';

export interface Coverage { low: number; mid: number; high: number } // 0..1 each
export type CoverageAt = (x: number, y: number) => Coverage;

export interface CloudInputs {
  cam: Cam;
  tSec: number;
  /** Wind the clouds drift with, m/s towards east/north (already sped up for visibility). */
  windX: number; windY: number;
  coverAt: CoverageAt;
  sunAlt: number; sunAz: number;
  overcast: number;
}

const ALT_REF = 1650; // camera altitude at z14, pitch 65, 900 px tall viewport
const TILE = 26_000; // metres at octave scale 1

interface LayerDef { key: keyof Coverage; frac: number; cap: number; n: number; size: [number, number]; opacity: number; puffs: number }
const LAYERS: LayerDef[] = [
  { key: 'low', frac: 0.2, cap: 1400, n: 150, size: [1500, 2600], opacity: 0.92, puffs: 3 },
  { key: 'mid', frac: 0.3, cap: 3200, n: 80, size: [1600, 2600], opacity: 0.6, puffs: 2 },
  { key: 'high', frac: 0.42, cap: 7000, n: 34, size: [3400, 5200], opacity: 0.42, puffs: 1 },
];

interface Puff { dx: number; dy: number; dz: number; s: number; sprite: number }
interface Candidate { layer: number; x0: number; y0: number; u: number; u2: number; size: number; alt: number; puffs: Puff[] }

function buildCandidates(): Candidate[] {
  const rnd = mulberry32(20261213);
  const out: Candidate[] = [];
  LAYERS.forEach((L, li) => {
    // Jittered grid (blue-noise-ish) so clouds don't clump.
    const g = Math.ceil(Math.sqrt(L.n));
    for (let k = 0; k < g * g; k++) {
      const x0 = ((k % g) + 0.15 + rnd() * 0.7) / g, y0 = (Math.floor(k / g) + 0.15 + rnd() * 0.7) / g;
      const puffs: Puff[] = [];
      for (let p = 0; p < L.puffs; p++) {
        puffs.push({
          dx: p ? (rnd() - 0.5) * 0.7 : 0, dy: p ? (rnd() - 0.5) * 0.5 : 0, dz: p ? (rnd() - 0.3) * 0.08 : 0,
          s: p ? 0.55 + rnd() * 0.35 : 1, sprite: li === 2 ? Sprite.Cirrus : Math.floor(rnd() * 3),
        });
      }
      out.push({ layer: li, x0, y0, u: rnd() * 0.92 + 0.02, u2: rnd(), size: L.size[0] + rnd() * (L.size[1] - L.size[0]), alt: 0.85 + rnd() * 0.3, puffs });
    }
  });
  return out;
}

const sstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t) as [number, number, number];

export function tintFor(sunAlt: number, overcast: number): CloudTint {
  const day = sstep(-7, 8, sunAlt);
  const golden = day * (1 - sstep(3, 18, sunAlt));
  let lit = mix([58, 64, 84], [255, 255, 255], day);
  lit = mix(lit, [255, 196, 150], golden * 0.65);
  lit = mix(lit, day > 0.5 ? [196, 200, 208] : [48, 52, 64], overcast * 0.55);
  let shade = mix([24, 27, 38], [146, 156, 176], day);
  shade = mix(shade, day > 0.5 ? [112, 116, 126] : [22, 24, 32], overcast * 0.6);
  const glow = mix([0, 0, 0], [62, 44, 30], 1 - day); // sodium-lit city glow on cloud bases at night
  return { lit, shade, glow };
}

interface Instance { position: [number, number, number]; size: number; sprite: number; color: [number, number, number, number]; d: number }

export class CloudField {
  private cands = buildCandidates();
  private atlas: HTMLCanvasElement | null = null;
  private tintKey = '';
  private tintAt = 0;
  private mapping = iconMapping();
  private clouds: Instance[] = [];
  private shadows: Instance[] = [];
  private camKey = '';
  private coverAt: CoverageAt | null = null;
  private placedAt = -Infinity;
  private cached: Layer[] | null = null;
  /** Number of sprites drawn last frame (for perf notes). */
  count = 0;
  shadowCount = 0;

  private ensureAtlas(sunAlt: number, overcast: number) {
    const key = `${Math.round(sunAlt / 2)}|${Math.round(overcast * 10)}`;
    const now = performance.now();
    if (this.atlas && (key === this.tintKey || now - this.tintAt < 60_000)) return;
    this.atlas = paintAtlas(tintFor(sunAlt, overcast));
    this.tintKey = key; this.tintAt = now;
  }

  update(i: CloudInputs): void {
    const { cam } = i;
    const atlas = this.atlas;
    this.ensureAtlas(i.sunAlt, i.overcast);
    // Clouds are world objects (deck.gl projects them), so while the camera is still they only need re-placing as
    // fast as the drift moves them on screen (~0.75 px per update), not every frame. That skips both this loop and
    // deck.gl's attribute re-upload for most frames (big battery saving on phones).
    const dist = Math.hypot(cam.cx - cam.x, cam.cy - cam.y, cam.alt);
    const camKey = `${cam.x}|${cam.y}|${cam.alt}|${cam.bearing}|${cam.pitch}|${cam.w}|${cam.h}|${i.overcast}|${Math.round(i.sunAlt * 4)}`;
    const pxPerSec = (Math.hypot(i.windX, i.windY) * 1.6 * cam.f) / Math.max(1, dist);
    const every = Math.min(0.25, 0.75 / Math.max(1e-6, pxPerSec));
    if (atlas === this.atlas && camKey === this.camKey && i.coverAt === this.coverAt && i.tSec - this.placedAt < every && i.tSec >= this.placedAt) return;
    // While the camera moves, re-place at most ~10× a second: deck.gl already projects the placed clouds with the new
    // camera every frame; only the near-camera fades and the octave blend follow a little later (perf pass, Dec 2026).
    if (atlas === this.atlas && i.coverAt === this.coverAt && camKey !== this.camKey && i.tSec - this.placedAt < 0.1 && i.tSec >= this.placedAt) return;
    this.camKey = camKey; this.coverAt = i.coverAt; this.placedAt = i.tSec; this.cached = null;
    const clouds: Instance[] = [], shadows: Instance[] = [];
    // Octave from the camera altitude, or (looking towards the horizon, pitch > ~65°) from its distance to the map
    // centre: otherwise the tile is smaller than the view distance and every cloud fades out at high pitch.
    const L = Math.log2(Math.max(1, cam.alt, dist * 0.42) / ALT_REF);
    const k0 = Math.max(-1, Math.min(4, Math.floor(L)));
    const frac = L < -1 ? 0 : L > 5 ? 1 : L - k0;
    const day = sstep(4, 14, i.sunAlt);
    const night = 1 - sstep(-7, 8, i.sunAlt);
    const sunTan = Math.tan((Math.max(8, i.sunAlt) * Math.PI) / 180);
    const az = (i.sunAz * Math.PI) / 180;
    const fh = Math.hypot(cam.fwd[0], cam.fwd[1]) || 1;
    const fx = cam.fwd[0] / fh, fy = cam.fwd[1] / fh;
    // Keep the map centre (what the user is looking at) clear: fade clouds out to a bit beyond it.
    const dc = Math.hypot(cam.cx - cam.x, cam.cy - cam.y);

    for (const [k, wOct] of [[k0, 1 - sstep(0, 1, frac)], [k0 + 1, sstep(0, 1, frac)]] as [number, number][]) {
      if (wOct < 0.01) continue;
      const S = 2 ** k, T = TILE * S;
      for (const c of this.cands) {
        const Ld = LAYERS[c.layer];
        const h = Math.min(Ld.cap, Ld.frac * ALT_REF * S) * c.alt;
        // Wrapped position around the camera ground point; wind moves the whole field.
        const wx = c.x0 * T + i.windX * i.tSec * (c.layer === 2 ? 1.6 : 1), wy = c.y0 * T + i.windY * i.tSec * (c.layer === 2 ? 1.6 : 1);
        const rx = ((((wx - cam.x) % T) + T * 1.5) % T) - T / 2, ry = ((((wy - cam.y) % T) + T * 1.5) % T) - T / 2;
        const edge = 1 - sstep(0.36 * T, 0.5 * T, Math.max(Math.abs(rx), Math.abs(ry)));
        if (edge <= 0) continue;
        const x = cam.x + rx, y = cam.y + ry;
        const cov = i.coverAt(x, y)[Ld.key];
        const covVis = sstep(c.u - 0.05, c.u + 0.05, cov);
        if (covVis <= 0.01) continue;
        const size = c.size * S * (0.75 + 0.55 * cov);
        const base = Ld.opacity * covVis * edge * wOct;

        // Ground shadow (low clouds, daytime, broken cover only: under overcast the light is diffuse).
        if (c.layer === 0 && day > 0) {
          const sa = 0.3 * base * day * (1 - sstep(0.6, 0.95, i.overcast));
          if (sa > 0.01) {
            const off = Math.min(1.5 * h, h / sunTan);
            const [lon, lat] = toLonLat(x - Math.sin(az) * off, y - Math.cos(az) * off);
            shadows.push({ position: [lon, lat, 2], size: size * 1.15, sprite: Sprite.Shadow, color: [255, 255, 255, Math.round(sa * 255)], d: 0 });
          }
        }

        // Fade clouds that would sit between the camera and the city, or cut through the camera.
        const H = Math.max(120, Math.abs(cam.alt - h));
        const near = sstep(Math.max(2.4 * H, 1.15 * dc), Math.max(3.7 * H, 1.75 * dc), Math.hypot(x - cam.x, y - cam.y));
        const through = sstep(0.15 * size, 0.5 * size, Math.abs(cam.alt - h));
        const behind = (x - cam.x) * fx + (y - cam.y) * fy < -size;
        let a = base * near * through * (night > 0.5 ? 0.8 : 1);
        if (behind || a < 0.01) continue;
        const stratus = c.layer === 0 && cov > 0.75 && c.u2 < (cov - 0.75) * 4;
        for (const p of c.puffs) {
          const [lon, lat] = toLonLat(x + p.dx * size, y + p.dy * size);
          const sp = stratus && p === c.puffs[0] ? Sprite.Stratus : p.sprite;
          const ps = size * p.s * (stratus ? 1.25 : 1);
          clouds.push({ position: [lon, lat, h * (1 + p.dz)], size: ps, sprite: sp, color: [255, 255, 255, Math.round(Math.min(1, a * (p.s < 1 ? 0.9 : 1)) * 255)], d: Math.hypot(x + p.dx * size - cam.x, y + p.dy * size - cam.y, h - cam.alt) });
        }
      }
    }
    clouds.sort((a, b) => b.d - a.d); // far to near: correct blending without depth writes
    this.clouds = clouds; this.shadows = shadows;
    this.count = clouds.length + shadows.length;
    this.shadowCount = shadows.length;
  }

  layers(): Layer[] {
    if (!this.atlas) return [];
    if (this.cached) return this.cached;
    const common = {
      iconAtlas: this.atlas as any, iconMapping: this.mapping, sizeUnits: 'meters' as const, alphaCutoff: 0.002,
      getPosition: (d: Instance) => d.position, getSize: (d: Instance) => d.size, getIcon: (d: Instance) => String(d.sprite),
      getColor: (d: Instance) => d.color, pickable: false,
      parameters: { depthWriteEnabled: false, depthCompare: 'less-equal' } as any,
    };
    // Cloud billboards always sit above the city (≥ ~300 m), but a screen-facing quad dips into the depth of the
    // ground and buildings below it and would get clipped: draw them without a depth test.
    const sky = { ...common, parameters: { depthWriteEnabled: false, depthCompare: 'always' } as any };
    return (this.cached = [
      new IconLayer<Instance>({ ...common, id: 'atmo-cloud-shadows', data: this.shadows, billboard: false }),
      new IconLayer<Instance>({ ...sky, id: 'atmo-clouds', data: this.clouds, billboard: true }),
    ]);
  }
}
