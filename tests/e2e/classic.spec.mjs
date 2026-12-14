// Browser checks of the classic MapLibre + deck.gl app (/classic/), at DPR 1 and 2 (projects in playwright.config.mjs).
// Data is frozen: /api answers from tests/fixtures/api, the clock is the recording time, /data holds a small tree and
// transit subset, other hosts come from tests/fixtures/web (or a local cache of the base map's tiles).
//
// At every camera step: no console errors or crashes, MapLibre and deck agree on the pixel ratio and the projection,
// no mesh instance floats (geometry probe on the live deck layers), every tree crown has its trunk, and picking finds a
// trunk between each sampled tree's ground point and its crown (ground-contact probe).
import { test, expect } from '@playwright/test';
import path from 'node:path';
import {
  openClassic, routeExternal, watchConsole, setCamera, settle, frames, canvasShot, alignmentProbe, geometryProbe,
  groundContactProbe, compareBaseline, frameTime, pageShot,
} from './helpers.mjs';

const SHOTS = process.env.E2E_SHOTS || path.join(path.dirname(new URL(import.meta.url).pathname), 'test-results/shots');
const MITTE = { lat: 52.5155, lon: 13.392, zoom: 15.6, bearing: -17, pitch: 62 };
const C = [MITTE.lon, MITTE.lat];
/** The layers that build 3D geometry or move, without the full-screen weather and sky effects (slow on software GL);
 *  the all-layers smoke test below loads everything once. */
const GEOMETRY_LAYERS = ['transit', 'trees', 'buildings3d', 'landmarks3d', 'markets', 'stations', 'landmarks'];

/** Assertions shared by every camera step. */
async function checkStep(page, con, name, { ground = true } = {}) {
  const a = await alignmentProbe(page);
  // one pixel ratio for MapLibre and deck (ef98810: the map rendered at 1.8x while deck drew at 2x)
  expect(a.mapRatio, `${name}: map pixel ratio`).toBe(Math.min(2, a.devicePixelRatio));
  expect(a.overlayRatio, `${name}: deck useDevicePixels`).toBe(a.mapRatio);
  expect(a.canvas[0] / a.canvas[2], `${name}: canvas backing / CSS size`).toBeCloseTo(a.mapRatio, 2);
  // deck projects the ground exactly where MapLibre does
  expect(a.maxErr, `${name}: deck vs MapLibre projection (px)`).toBeLessThan(0.5);

  const g = await geometryProbe(page);
  expect(g.floating, `${name}: floating mesh instances`).toEqual([]);
  expect(g.crownsWithoutTrunk, `${name}: tree crowns drawn without trunks`).toEqual([]);
  expect(g.gaps, `${name}: gaps between trunk top and crown`).toEqual([]);

  let gc = null;
  if (ground && g.trees.crowns > 0) {
    gc = await groundContactProbe(page);
    expect(gc.error, `${name}: probe error`).toBeUndefined();
    if (gc.checked >= 5) expect(gc.hits / gc.checked, `${name}: trees touching the ground (misses: ${JSON.stringify(gc.misses)})`).toBeGreaterThanOrEqual(0.85);
  }
  expect(con.errors, `${name}: console errors`).toEqual([]);
  return { a, g, gc };
}

test.describe('classic app', () => {
  test('all layers load without console errors', async ({ page, baseURL }, info) => {
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await openClassic(page, { base: baseURL, view: MITTE });
    await settle(page);
    await canvasShot(page, path.join(SHOTS, `classic-${info.project.name}-all-layers.png`));
    await checkStep(page, con, 'all layers', { ground: false });
    // the app's own requests all answered (fixtures cover every /api and /data path the scene asks for)
    expect(con.failedLoads.filter((l) => !/\/data\/buildings3d\//.test(l)), 'failed loads').toEqual([]);
  });

  test('camera sequence: zoom out, zoom in, rotate', async ({ page, baseURL }, info) => {
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await openClassic(page, { base: baseURL, view: MITTE, layers: GEOMETRY_LAYERS });
    await settle(page);
    const steps = [
      ['start', {}],
      ['zoom-out-13', { zoom: 13 }],
      ['zoom-out-11', { zoom: 11, pitch: 45 }],
      ['zoom-in-14.4', { center: C, zoom: 14.4, pitch: 62 }],
      ['zoom-in-16.2', { zoom: 16.2 }],
      ['rotate-70', { bearing: 70 }],
      ['rotate-160-pitch-72', { bearing: 160, pitch: 72 }],
      ['zoom-out-15', { zoom: 15, bearing: -100 }],
    ];
    // E2E_STEPS=start,zoom-in-16.2 runs a subset (the camera moves are absolute, so any subset is a valid sequence)
    const only = process.env.E2E_STEPS ? process.env.E2E_STEPS.split(',') : null;
    const log = [];
    for (const [name, cam] of steps) {
      if (only && !only.includes(name)) continue;
      const t0 = Date.now();
      await setCamera(page, cam);
      const ft = await frameTime(page, 3);
      const t1 = Date.now();
      await canvasShot(page, path.join(SHOTS, `classic-${info.project.name}-${name}.png`));
      const t2 = Date.now();
      const r = await checkStep(page, con, name);
      console.log(`  ${name}: settle ${((t1 - t0) / 1000).toFixed(1)} s, shot ${((t2 - t1) / 1000).toFixed(1)} s, probes ${((Date.now() - t2) / 1000).toFixed(1)} s`);
      log.push(`${name} (${((Date.now() - t0) / 1000).toFixed(1)} s, frame ${ft.toFixed(0)} ms): trees ${r.g.trees.crowns} in ${r.g.trees.tiles} tiles, mesh instances ${r.g.instances}, ground probe ${r.gc ? `${r.gc.hits}/${r.gc.checked}` : '-'}`);
    }
    console.log(`[${info.project.name}]\n  ` + log.join('\n  '));
  });

  test('follow a vehicle', async ({ page, baseURL }, info) => {
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await openClassic(page, { base: baseURL, view: { ...MITTE, zoom: 15 }, layers: ['transit', 'stations'], hideUi: false });
    await settle(page);
    // a vehicle on screen: scan the viewport with deck picking
    const findVehicle = () => page.evaluate(() => {
      const deck = window.__lb.overlay._deck, ids = ['transit-vehicles', 'transit-vehicles-mid', 'transit-halo'];
      const layerIds = deck.props.layers.flat(Infinity).filter((l) => l && ids.includes(l.id)).map((l) => l.id);
      if (!layerIds.length) return null;
      const w = deck.width, h = deck.height;
      for (let y = h * 0.3; y < h * 0.9; y += 30) for (let x = w * 0.1; x < w * 0.6; x += 30) {
        const p = deck.pickObject({ x, y, radius: 4, layerIds });
        if (p) return { x: p.x, y: p.y, layer: p.layer.id };
      }
      return null;
    });
    let v = null;
    for (let k = 0; k < 20 && !v; k++) { v = await findVehicle(); if (!v) await page.waitForTimeout(500); }
    expect(v, 'a vehicle on screen').not.toBeNull();
    await page.mouse.click(v.x, v.y);
    const card = page.locator('aside.lb-card');
    await expect(card).toBeVisible();
    await expect(page.locator('#lb-card-title')).not.toHaveText('');
    const title = await page.locator('#lb-card-title').textContent();
    await card.locator('button[aria-pressed]').click();
    await expect(card.locator('button[aria-pressed]')).toHaveAttribute('aria-pressed', 'true');
    // the camera flies to it and keeps it in frame: the vehicle is picked near the follow point
    await page.waitForTimeout(3500);
    await settle(page);
    const near = await page.evaluate(() => {
      const deck = window.__lb.overlay._deck;
      const card = document.querySelector('aside.lb-card').getBoundingClientRect();
      const W = window.innerWidth, H = window.innerHeight;
      // the follow point: the middle of the map area the card leaves free (ui/hud.ts focusOffset)
      const off = card.top > H / 2 + 24 || card.left > W / 2 + 24 ? [0, 0] : card.width > W * 0.8 ? [0, 0] : [card.left / 2 - W / 2, 0];
      const cx = W / 2 + off[0], cy = H / 2 + off[1];
      const ids = deck.props.layers.flat(Infinity).filter((l) => l && /^transit-(vehicles|halo)/.test(l.id)).map((l) => l.id);
      const p = deck.pickObject({ x: cx, y: cy, radius: 60, layerIds: ids });
      return { cx, cy, hit: p ? p.layer.id : null };
    });
    await canvasShot(page, path.join(SHOTS, `classic-${info.project.name}-follow.png`));
    expect(near.hit, `followed vehicle (${title}) near the follow point ${near.cx},${near.cy}`).not.toBeNull();
    await checkStep(page, con, 'follow', { ground: false });
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
  });

  test('open cards: tree and back', async ({ page, baseURL }, info) => {
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await openClassic(page, { base: baseURL, view: { ...MITTE, zoom: 16.4, pitch: 50 }, layers: ['trees', 'landmarks3d', 'buildings3d'], hideUi: false });
    await settle(page);
    // the middle of a near tree's crown, on screen
    const t = await page.evaluate(() => {
      const deck = window.__lb.overlay._deck, vp = deck.getViewports()[0];
      for (const l of deck.props.layers.flat(Infinity)) {
        if (!l || !/^trees-round-/.test(l.id) || !l.props.pickable) continue;
        const a = l.props.data.attributes, pos = a.getPosition.value, mat = a.instanceModelMatrix.value;
        for (let i = 0; i < l.props.data.length; i++) {
          const p = vp.project([pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2] + mat[i * 12 + 8] / 2]);
          if (p[0] > 300 && p[0] < vp.width - 300 && p[1] > 200 && p[1] < vp.height - 120) {
            const hit = deck.pickObject({ x: p[0], y: p[1], radius: 2 });
            if (hit && /^trees-/.test(hit.layer.id)) return { x: p[0], y: p[1] };
          }
        }
      }
      return null;
    });
    expect(t, 'a tree on screen').not.toBeNull();
    await page.mouse.click(t.x, t.y);
    const card = page.locator('aside.lb-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Baumbestand Berlin');
    await pageShot(page, path.join(SHOTS, `classic-${info.project.name}-tree-card.png`));
    await page.locator('.lb-card-close').click();
    await expect(card).toBeHidden();
    expect(con.errors).toEqual([]);
  });

  test('visual baselines (frozen data, no base-map tiles)', async ({ page, baseURL }, info) => {
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await openClassic(page, { base: baseURL, view: MITTE, layers: ['trees', 'landmarks3d'], basemap: false });
    await settle(page);
    const scenes = [
      ['mitte', {}],
      ['mitte-close-rotated', { zoom: 16.6, bearing: 120, pitch: 70 }],
      ['mitte-after-zoom-out-in', null], // zoom out to 12 and back: the LOD/tile caches must give the same frame
    ];
    const outDir = path.join(info.outputDir, 'visual-diff');
    const fails = [];
    for (const [name, cam] of scenes) {
      if (cam) await setCamera(page, cam);
      else { await setCamera(page, { zoom: 12 }); await setCamera(page, { center: C, zoom: 16.6, bearing: 120, pitch: 70 }); }
      await frames(page, 6);
      const buf = await canvasShot(page, path.join(SHOTS, `baseline-${info.project.name}-${name}.png`));
      const r = compareBaseline(buf, `${info.project.name}-${name}`, { outDir });
      if (!r.updated && r.ratio > 0.006) fails.push(`${name}: ${(r.ratio * 100).toFixed(2)} % pixels differ ${r.reason ?? ''}`);
      await checkStep(page, con, name, { ground: true });
    }
    expect(fails, `visual diffs (images in ${outDir})`).toEqual([]);
  });
});
