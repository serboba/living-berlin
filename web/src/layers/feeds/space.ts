// Space: the ISS and the brightest satellites, propagated in the browser with SGP4 (satellite.js) from CelesTrak
// orbital elements (served by /api/feeds/celestrak; the server downloads them at most every 2 h).
// Real orbits are hundreds of km up, far outside a city view, so the sky is drawn as a flattened dome around the view
// centre: each object sits in its true direction (azimuth/elevation from Berlin) at a compressed distance (R·cos el
// across, H·sin el up). Only objects above Berlin's horizon appear. The ISS gets a bright light, a label, and its sky
// path for the current (or the coming) pass with the path's footprint on the ground. Brightness follows real
// visibility: sunlit satellites against a dark sky shine; ones in the Earth's shadow or in daylight are faint.
import { PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers';
import type { Layer, PickingInfo } from '@deck.gl/core';
import type maplibregl from 'maplibre-gl';
import type { SatRec } from 'satellite.js';
import type { LayerController, LayerMeta, Selection } from '../../core/types.ts';
import type { SpaceData } from '../../../../server/src/feeds/space.ts';
import { sunPosition } from '../../map/sun.ts';
import { blendFor, fmtDateTime, fmtDuration, groundGlow, isDark, pollFeed, CHARSET } from './_glow.ts';
import { compass, epochOf, look, nextPass, satrecOf, type Look, type Pass } from './_orbits.ts';

const ID = 'space';
const POLL_MS = 30 * 60_000;
/** Dome size follows the zoom so it stays in frame: radius ≈ 430 screen px at the horizon, height 0.62 of that. */
const DOME_PX = 430;
const DOME_FLAT = 0.62;
const ISS = 25544;
/** SGP4 propagation interval (ms): at most a few pixels of motion on the compressed sky dome. */
const PROP_MS = 300;
const KX = Math.cos((52.52 * Math.PI) / 180) * 111_320;
const KY = 110_574;
const ISS_RGB: [number, number, number] = [255, 236, 190];
const SAT_RGB: [number, number, number] = [200, 220, 255];

interface Sat { norad: number; name: string; rec: SatRec; epoch: Date }
interface Up { sat: Sat; look: Look; pos: [number, number, number]; bright: boolean }

/** Az/el → a point on the flattened dome around (lon, lat). */
let domeR = 6000; // m, updated each frame from the zoom
function domePos(c: [number, number], az: number, el: number): [number, number, number] {
  const a = (az * Math.PI) / 180, e = (Math.max(0, el) * Math.PI) / 180;
  const r = domeR * Math.cos(e);
  return [c[0] + (r * Math.sin(a)) / KX, c[1] + (r * Math.cos(a)) / KY, 40 + domeR * DOME_FLAT * Math.sin(e)];
}

export default function createSpaceLayer(): LayerController {
  let map: maplibregl.Map | null = null;
  let sats: Sat[] = [];
  let iss: Sat | null = null;
  let env: { updated: number | null; stale: boolean; error?: string | null; data: SpaceData | null } | null = null;
  let pass: Pass | null = null;
  let passAt = 0;
  let passSky: { az: number; el: number }[] = [];
  let up: Up[] = [];
  let issNow: Up | null = null;
  let issLook: Look | null = null;
  let lastProp = 0;
  let upLooks: Omit<Up, 'pos'>[] = [];
  let issBright = false;
  let issArr: Up[] = [];
  let passPaths: { sky: [number, number, number][][]; ground: [number, number, number][][] } = { sky: [], ground: [] };
  let viewKey = '';
  let projVer = 0;
  let selected: string | null = null;
  let meta: LayerMeta = { updated: null, stale: true, summary: 'Loading orbits…' };
  let metaAt = 0;
  let lastFrame = Date.now();

  function update(e: typeof env) {
    env = e;
    if (e?.data?.sats?.length) {
      const next: Sat[] = [];
      for (const t of e.data.sats) {
        const rec = satrecOf(t.line1, t.line2);
        if (rec) next.push({ norad: t.norad, name: t.name.replace(/\s+/g, ' ').trim(), rec, epoch: epochOf(rec) });
      }
      sats = next;
      iss = sats.find((s) => s.norad === ISS) ?? null;
      pass = null; // recompute with the new elements
      passAt = 0;
    }
    metaAt = 0;
  }

  function refreshPass(now: number) {
    if (!iss) return;
    if (pass && now < pass.set && now - passAt < 10 * 60_000) return;
    pass = nextPass(iss.rec, now, 10, 72);
    passAt = now;
    passSky = [];
    if (pass) {
      for (let t = pass.rise; t <= pass.set; t += 15_000) {
        const l = look(iss.rec, new Date(t), false);
        if (l) passSky.push({ az: l.az, el: l.el });
      }
    }
  }

  /** SGP4 for every object (the costly part): only every PROP_MS. Dome positions are projected separately. */
  function propagateAll(now: number) {
    const date = new Date(now);
    const dark = sunPosition(date).altitude <= -6;
    const out: Omit<Up, 'pos'>[] = [];
    for (const s of sats) {
      if (s.norad === ISS) continue;
      const l = look(s.rec, date);
      if (!l || l.el <= 0) continue;
      out.push({ sat: s, look: l, bright: dark && l.sunlit });
    }
    upLooks = out;
    issLook = iss ? look(iss.rec, date) : null;
    issBright = !!issLook?.sunlit && dark;
  }

  /** Looks → points on the dome around the view centre (cheap; after each propagation or camera move). */
  function project(center: [number, number], zoom: number) {
    domeR = DOME_PX * (40_075_016 * Math.cos((center[1] * Math.PI) / 180)) / (512 * 2 ** zoom);
    up = upLooks.map((u) => ({ ...u, pos: domePos(center, u.look.az, u.look.el) }));
    issNow = issLook && issLook.el > 0 && iss ? { sat: iss, look: issLook, pos: domePos(center, issLook.az, issLook.el), bright: issBright } : null;
    issArr = issNow ? [issNow] : [];
    const sky = passSky.map((p) => domePos(center, p.az, p.el));
    passPaths = { sky: [sky], ground: [sky.map((p) => [p[0], p[1], 2] as [number, number, number])] };
    projVer++;
  }

  function buildMeta(now: number) {
    const e = env;
    const tleAge = iss ? (now - iss.epoch.getTime()) / 86_400_000 : null;
    let summary: string;
    const stats: Record<string, string | number> = {};
    if (!iss) summary = e?.error ? `Orbits unavailable (${e.error})` : 'No ISS elements yet';
    else if (issLook && issLook.el > 0) {
      summary = `ISS above Berlin now · ${Math.round(issLook.el)}° ${compass(issLook.az)}${issLook.sunlit && sunPosition(new Date(now)).altitude <= -6 ? ' · visible' : ''}`;
      stats['ISS'] = `${Math.round(issLook.el)}° ${compass(issLook.az)}`;
    } else if (pass) {
      summary = `ISS over Berlin in ${fmtDuration(pass.rise - now)}, max ${Math.round(pass.maxEl)}°${pass.visible ? ' · visible' : ''}`;
      stats['Next ISS pass'] = `in ${fmtDuration(pass.rise - now)}`;
      stats['Max elevation'] = `${Math.round(pass.maxEl)}°`;
    } else summary = 'No ISS pass above 10° in the next 3 days';
    stats['Satellites up'] = up.length + (issLook && issLook.el > 0 ? 1 : 0);
    if (issLook) stats['ISS altitude'] = `${Math.round(issLook.altKm)} km`;
    meta = {
      updated: e?.updated ?? null,
      stale: !!e?.stale || (tleAge !== null && tleAge > 14),
      error: e?.error ?? (e?.data?.blocked ?? null),
      summary,
      stats,
      legend: [
        { color: '#ffecbe', label: 'ISS (light, label and pass path)' },
        { color: '#c8dcff', label: 'Bright satellites, sunlit in a dark sky', count: up.filter((u) => u.bright).length },
        { color: '#56627a', label: 'Satellites in shadow or daylight', count: up.filter((u) => !u.bright).length },
        { color: '#ffffff', label: 'Sky drawn as a compressed dome' },
      ],
    };
  }

  const ctrl: LayerController = {
    id: ID,
    label: 'Space',
    color: '#ffecbe',
    group: 'Sky',
    visible: true,
    start(m) {
      map = m;
      pollFeed<SpaceData>('celestrak', POLL_MS, update);
    },
    setVisible(v) { ctrl.visible = v; },
    meta() {
      const now = Date.now();
      if (now - metaAt > 1000) {
        refreshPass(now);
        if (iss && !issLook) issLook = look(iss.rec, new Date(now));
        buildMeta(now);
        metaAt = now;
      }
      return meta;
    },
    deckLayers(nowMs) {
      if (!sats.length || !map) return [];
      const c = map.getCenter();
      const zoom = map.getZoom();
      lastFrame = nowMs;
      // Satellites move slowly on screen: propagate every PROP_MS and keep the layer data unchanged in between
      // (re-projecting only when the camera moves), instead of SGP4 + fresh arrays on every frame.
      const tick = nowMs - lastProp >= PROP_MS;
      if (tick) { lastProp = nowMs; refreshPass(nowMs); propagateAll(nowMs); }
      const key = `${c.lng},${c.lat},${zoom}`;
      if (tick || key !== viewKey) { viewKey = key; project([c.lng, c.lat], zoom); }
      if (!ctrl.visible) return [];
      const dark = isDark(nowMs);
      const t = nowMs / 1000;
      const layers: Layer[] = [];
      // ISS sky path for the current pass, or the coming one when it starts within 3 hours.
      const inPass = !!issNow;
      if (pass && passSky.length > 1 && (inPass || pass.rise - nowMs < 3 * 3_600_000)) {
        const a = inPass ? 1 : 0.45;
        layers.push(
          new PathLayer({
            id: `${ID}-pass-ground`, data: passPaths.ground, getPath: (d: any) => d,
            getColor: dark ? [255, 236, 190, Math.round(60 * a)] : [120, 90, 40, Math.round(70 * a)],
            getWidth: 2, widthUnits: 'pixels', billboard: true, parameters: blendFor(dark) as any,
            updateTriggers: { getColor: `${dark}|${a}` },
          }),
          new PathLayer({
            id: `${ID}-pass-sky`, data: passPaths.sky, getPath: (d: any) => d,
            getColor: dark ? [255, 236, 190, Math.round(150 * a)] : [150, 110, 40, Math.round(170 * a)],
            getWidth: 2.2, widthUnits: 'pixels', billboard: true, jointRounded: true, capRounded: true,
            parameters: { ...blendFor(dark), depthCompare: 'always', depthWriteEnabled: false } as any,
            updateTriggers: { getColor: `${dark}|${a}` },
          }),
        );
      }
      if (up.length) {
        layers.push(
          groundGlow<Up>({
            id: `${ID}-sat-glow`, data: up, dark: true, billboard: true, position: (u) => u.pos,
            size: (u) => (u.bright ? 18 : 9), color: (u) => (u.bright ? [...SAT_RGB, 150] : [86, 98, 122, 90]) as any,
            trigger: projVer,
          }),
          new ScatterplotLayer<Up>({
            id: `${ID}-sats`, data: up, getPosition: (u) => u.pos, billboard: true,
            getRadius: (u) => (u.bright ? 2.2 : 1.4), radiusUnits: 'pixels',
            getFillColor: (u) => (u.bright ? [235, 242, 255, 255] : dark ? [120, 135, 165, 200] : [70, 80, 100, 200]),
            pickable: true, parameters: { depthCompare: 'always', depthWriteEnabled: false } as any,
            updateTriggers: { getFillColor: `${projVer}|${dark}`, getRadius: projVer, getPosition: projVer },
          }),
        );
      }
      if (issNow) {
        const tw = 0.85 + 0.15 * Math.sin(t * 5.3) * Math.sin(t * 2.1);
        const sel = selected === `sat:${ISS}`;
        layers.push(
          groundGlow<Up>({
            id: `${ID}-iss-halo`, data: issArr, dark: true, billboard: true, position: (u) => u.pos, opacity: tw,
            size: () => (sel ? 120 : 90), color: (u) => [...ISS_RGB, u.bright ? 200 : 120] as any, trigger: `${projVer}|${sel}`,
          }),
          new ScatterplotLayer<Up>({
            id: `${ID}-iss`, data: issArr, getPosition: (u) => u.pos, billboard: true,
            getRadius: 4.5, radiusUnits: 'pixels', getFillColor: [255, 250, 235, 255],
            stroked: sel, getLineColor: [255, 255, 255, 255], lineWidthMinPixels: 2,
            pickable: true, parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getPosition: projVer },
          }),
          new TextLayer<Up>({
            id: `${ID}-iss-label`, data: issArr, getPosition: (u) => u.pos,
            getText: (u) => `ISS  ${Math.round(u.look.el)}°`, getSize: 12, sizeUnits: 'pixels',
            fontFamily: 'Mona Sans Variable, system-ui, sans-serif', fontWeight: 650, characterSet: CHARSET,
            getColor: dark ? [255, 240, 210, 240] : [60, 45, 20, 240], outlineWidth: 2,
            outlineColor: dark ? [10, 12, 24, 220] : [255, 255, 255, 220], fontSettings: { sdf: true },
            getPixelOffset: [12, -12], getTextAnchor: 'start', getAlignmentBaseline: 'bottom',
            parameters: { depthCompare: 'always', depthWriteEnabled: false } as any, updateTriggers: { getPosition: projVer, getText: projVer, getColor: dark },
          }),
        );
      }
      return layers;
    },
    select(info: PickingInfo): Selection | null {
      if (!info.object || (info.layer?.id !== `${ID}-sats` && info.layer?.id !== `${ID}-iss`)) return null;
      const u = info.object as Up;
      const s = u.sat;
      const key = `sat:${s.norad}`;
      const l = u.look; // as drawn in the last frame (≤ 0.5 s old)
      const skyDark = u.bright || sunPosition(new Date(lastFrame)).altitude <= -6;
      const vis = l.el <= 0 ? 'below the horizon' : !l.sunlit ? "in the Earth's shadow (not visible)" : !skyDark ? 'sunlit, but the sky is too bright' : 'visible to the naked eye (sunlit, dark sky)';
      const fields: [string, string][] = [
        ['Altitude', `${Math.round(l.altKm)} km`],
        ['Speed', `${Math.round(l.speedKmh).toLocaleString('en-US')} km/h`],
        ['In the sky', `${Math.round(l.el)}° up, ${compass(l.az)} (${Math.round(l.az)}°)`],
        ['Distance', `${Math.round(l.rangeKm).toLocaleString('en-US')} km`],
        ['Visibility', vis],
        ['Over', `${Math.abs(l.lat).toFixed(1)}°${l.lat >= 0 ? 'N' : 'S'} ${Math.abs(l.lon).toFixed(1)}°${l.lon >= 0 ? 'E' : 'W'}`],
      ];
      if (s.norad === ISS && pass) {
        fields.push(['This/next pass', `${fmtDateTime(new Date(pass.rise).toISOString())}–${fmtDateTime(new Date(pass.set).toISOString()).split(' ').pop()}, max ${Math.round(pass.maxEl)}° ${compass(pass.maxAz)}${pass.visible ? ', visible' : ''}`]);
      }
      fields.push(['NORAD id', String(s.norad)]);
      fields.push(['Elements from', `${fmtDateTime(s.epoch.toISOString())} (CelesTrak)`]);
      return {
        kind: 'other',
        followable: true,
        key,
        title: s.norad === ISS ? 'International Space Station' : s.name,
        subtitle: `${Math.round(l.altKm)} km up · ${Math.round(l.el)}° ${compass(l.az)}`,
        color: s.norad === ISS ? '#ffecbe' : '#c8dcff',
        basis: 'estimated', // propagated from CelesTrak orbital elements (SGP4), not tracked
        fields,
        position: () => {
          const cur = s.norad === ISS ? issNow : up.find((x) => x.sat.norad === s.norad);
          return cur ? [cur.pos[0], cur.pos[1]] : null;
        },
      };
    },
    setSelected(key) { selected = key; },
  };
  return ctrl;
}
