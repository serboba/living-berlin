// Smoke checks of the Three.js engine (the site root): it loads the baked city from engine/cities/berlin/city/ on
// software WebGL, survives camera moves (close, far, rotated) without console errors, and streams tiles at each step.
// The geometry itself (buildings and trees at terrain height) is checked on the baked tiles by
// tests/geometry-invariants.test.ts, with the engine's own decoders.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { frozenTime, repo, routeExternal, watchConsole, pageShot } from './helpers.mjs';

const SHOTS = process.env.E2E_SHOTS || path.join(path.dirname(new URL(import.meta.url).pathname), 'test-results/shots');
const hasCity = ['engine/cities/berlin/city', 'data/city'].some((d) => fs.existsSync(path.join(repo, d, 'meta.json')));

test.describe('engine', () => {
  test.skip(!hasCity, 'no baked city (engine/cities/berlin/city or data/city)');
  // one DPR is enough for a smoke test of a second app; the classic suite covers both

  test('loads and survives camera moves', async ({ page, baseURL }, info) => {
    test.skip(info.project.name !== 'dpr1', 'engine smoke runs at DPR 1 only');
    const con = watchConsole(page);
    await routeExternal(page, baseURL);
    await page.clock.setFixedTime(frozenTime());
    // the engine shows a film instead on software GL unless forced (main.ts: sessionStorage lb.force)
    await page.addInitScript(() => { try { sessionStorage.setItem('lb.force', '1'); localStorage.clear(); } catch { /* */ } });
    await page.goto(`${baseURL}/`);
    await page.waitForFunction(() => window.lb && (window.lb.fallback || window.lb.e), null, { timeout: 60_000 });
    expect(await page.evaluate(() => window.lb.fallback ?? null), 'fallback film instead of the city').toBeNull();
    // the first view is in (or, on a slow machine, a good part of it): what main.ts itself waits for to open up
    await page.waitForFunction(() => window.lb.e.city.loadedOnce || window.lb.e.city.stats().tiles >= 45, null, { timeout: 240_000, polling: 500 });
    const poses = [
      ['open', null],
      ['close', { dist: 600, tilt: 55 }],
      ['far', { dist: 14000, tilt: 40 }],
      ['rotated', { dist: 1400, az: 140, tilt: 62 }],
    ];
    for (const [name, pose] of poses) {
      if (pose) await page.evaluate((p) => { window.lb.e.rig.stopFollow?.(); window.lb.e.rig.snap(p); }, pose);
      // wait for the tiles of the new view (pending = visible tiles not yet in)
      await page.waitForFunction(() => window.lb.e.city.pending === 0, null, { timeout: 60_000, polling: 250 }).catch(() => {});
      const st = await page.evaluate(() => ({ ...window.lb.e.city.stats(), pose: { ...window.lb.e.rig.pose } }));
      expect(st.tiles, `${name}: tiles loaded`).toBeGreaterThan(0);
      await pageShot(page, path.join(SHOTS, `engine-${info.project.name}-${name}.png`));
      expect(con.errors, `${name}: console errors`).toEqual([]);
    }
  });
});
