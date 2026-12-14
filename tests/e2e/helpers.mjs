// Shared helpers for the e2e specs: frozen clock, recorded external requests, console capture, map control and the
// in-page probes (geometry, ground contact, map/deck alignment).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, '../..');
export const fixtures = path.join(repo, 'tests/fixtures');
export const RECORD = process.env.E2E_RECORD === '1';
const clockFile = path.join(fixtures, 'clock.json');

/** The frozen wall clock: the moment the /api fixtures were recorded. */
export function frozenTime() {
  // a recording run starts a new clock (kept for the whole run: rewritten only when older than 15 minutes)
  if (RECORD && (!fs.existsSync(clockFile) || Date.now() - fs.statSync(clockFile).mtimeMs > 15 * 60_000)) {
    fs.mkdirSync(fixtures, { recursive: true });
    // whole minutes, so the recorded data and the clock agree to within the feeds' own polling
    fs.writeFileSync(clockFile, JSON.stringify({ time: new Date(Math.floor(Date.now() / 60000) * 60000).toISOString(), note: 'frozen clock of the e2e suite: when tests/fixtures/api was recorded' }, null, 2) + '\n');
  }
  return Date.parse(JSON.parse(fs.readFileSync(clockFile, 'utf8')).time);
}

/** Requests to other hosts (OpenFreeMap TileJSON, tiles and glyphs, Geoportal imagery, photos) go to the test
 *  server's /__ext/<host>/<path>, which answers from tests/fixtures/web/ (or, with E2E_RECORD=1, fetches live and
 *  stores the answer), so frames are stable and the suite runs offline. MapLibre fetches tiles from a web worker,
 *  which Playwright's routing does not see: TileJSON answers are rewritten so their tile URLs point at /__ext/ too. */
export async function routeExternal(page, base) {
  const missing = [];
  const toLocal = (u) => u.replace(/^https?:\/\//, `${base}/__ext/`);
  await page.context().route((url) => !url.href.startsWith(base) && /^https?:/.test(url.protocol), async (route) => {
    const url = route.request().url();
    try {
      const r = await route.fetch({ url: toLocal(url) });
      if (r.status() === 404) missing.push(url);
      let body = await r.body();
      const type = r.headers()['content-type'] ?? '';
      if (type.includes('json') && body.includes('"tiles"')) {
        const j = JSON.parse(body.toString('utf8'));
        if (Array.isArray(j.tiles)) { j.tiles = j.tiles.map(toLocal); body = Buffer.from(JSON.stringify(j)); }
      }
      return route.fulfill({ status: r.status(), contentType: type || 'application/octet-stream', body, headers: { 'access-control-allow-origin': '*' } });
    } catch (e) {
      missing.push(url);
      return route.abort();
    }
  });
  return missing;
}

/** Console errors and page crashes. Resource 404s for things deliberately not in the fixtures are kept apart. */
export function watchConsole(page) {
  const errors = [], failedLoads = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource/.test(t)) failedLoads.push(`${t} ${m.location()?.url ?? ''}`);
    else errors.push(t);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('crash', () => errors.push('page crashed'));
  return { errors, failedLoads };
}

/** Open the classic app on a camera, with the clock frozen, and wait for the first full render. */
export async function openClassic(page, { base, view, layers, hideUi = true, basemap = true } = {}) {
  await page.clock.setFixedTime(frozenTime());
  // the user's saved layer switches would change the scene
  await page.addInitScript(() => { try { localStorage.clear(); } catch { /* */ } });
  const q = layers ? `?layers=${layers.join(',')}` : '';
  const h = view ? `#${view.lat},${view.lon},${view.zoom},${view.bearing ?? 0},${view.pitch ?? 60}` : '';
  await page.goto(`${base}/classic/${q}${h}`);
  await page.waitForFunction(() => !!(window.__map && window.__lb), null, { timeout: 120_000 });
  await page.waitForFunction(() => window.__map.loaded() || window.__map.isStyleLoaded(), null, { timeout: 120_000 });
  if (!basemap) await hideBasemap(page);
  if (hideUi) await page.addStyleTag({ content: '.lb-hud, .lb-loader, .maplibregl-control-container { visibility: hidden !important; }' });
  else await page.waitForFunction(() => !document.querySelector('.lb-loader') || getComputedStyle(document.querySelector('.lb-loader')).display === 'none' || document.querySelector('.lb-loader').hidden, null, { timeout: 20_000 }).catch(() => {});
}

/** Hide every base-map layer drawn from the OpenFreeMap tiles (deterministic scenes: only the app's own data and the
 *  committed far-skyline asset stay). The app re-applies paint properties on a theme change, not visibility. */
export function hideBasemap(page) {
  return page.evaluate(() => {
    const m = window.__map;
    for (const l of m.getStyle().layers) if (l.source === 'openmaptiles') m.setLayoutProperty(l.id, 'visibility', 'none');
  });
}

/** Jump the camera (no animation) and wait until tiles, deck layers and data have settled. */
export async function setCamera(page, cam) {
  await page.evaluate((c) => {
    const m = window.__map;
    m.jumpTo({ center: c.center ?? m.getCenter(), zoom: c.zoom ?? m.getZoom(), bearing: c.bearing ?? m.getBearing(), pitch: c.pitch ?? m.getPitch() });
  }, cam);
  await settle(page);
}

/** Wait until the base map's tiles, the tree tiles and the 3D models have loaded (the map is animated, so MapLibre's
 *  'idle' rarely fires), then a few frames so deck has drawn the latest layers. */
export async function settle(page, { timeout = 30_000 } = {}) {
  await page.waitForFunction(() => {
    const m = window.__map, t = window.__trees?.state();
    const ok = m.isStyleLoaded() !== false && m.areTilesLoaded() && (!t || t.pending.length === 0);
    window.__settleOk = ok ? (window.__settleOk ?? 0) + 1 : 0;
    return window.__settleOk >= 3; // three polls in a row
  }, null, { timeout, polling: 150 }).catch(() => { /* a slow tile is reported by the probes, not here */ });
  await frames(page, 4);
  await gpuSync(page);
}

/** Wait until the GPU has finished the frames queued so far (a 1-pixel readback in a render event). On software GL
 *  requestAnimationFrame keeps ticking while the GPU process is still compiling shaders and drawing earlier frames;
 *  the first readback after a load pays for all of it (seconds on a CI runner, minutes on a crowded machine). */
export function gpuSync(page) {
  return page.evaluate(() => new Promise((ok) => {
    const m = window.__map, gl = m.painter?.context?.gl;
    if (!gl) { ok(undefined); return; }
    m.once('render', () => { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); ok(undefined); });
    m.triggerRepaint();
  }));
}

/** Mean frame time over n frames (ms): SwiftShader is slow, the specs size their waits by it. */
export function frameTime(page, n = 5) {
  return page.evaluate((n) => new Promise((ok) => { const t0 = performance.now(); let k = 0; const f = () => (++k >= n ? ok((performance.now() - t0) / n) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
}

/** Let the page draw n frames. */
export function frames(page, n = 2) {
  return page.evaluate((n) => new Promise((ok) => { let k = 0; const f = () => (++k >= n ? ok(undefined) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
}

/** The map canvas as a PNG, read back inside MapLibre's render event (the WebGL buffer is not preserved, so it is
 *  read in the frame that drew it). No compositor screenshot: those stall for minutes on a busy software-GL page,
 *  and the HUD (clocks, live counters) is left out by construction. */
export async function canvasShot(page, file) {
  const dataUrl = await page.evaluate(() => new Promise((ok, no) => {
    const m = window.__map;
    const t = setTimeout(() => no(new Error('no render event within 30 s')), 30_000);
    m.once('render', () => { clearTimeout(t); ok(m.getCanvas().toDataURL('image/png')); });
    m.triggerRepaint();
  }));
  const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf); }
  return buf;
}

/** A full-page screenshot (with the HUD), best effort: skipped if the compositor does not deliver in time. */
export async function pageShot(page, file) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); await page.screenshot({ path: file, timeout: 20_000, animations: 'disabled' }); return true; } catch { return false; }
}

/** MapLibre's and deck's pixel ratios, and how far deck's projection is from MapLibre's at a few ground points (px). */
export function alignmentProbe(page) {
  return page.evaluate(() => {
    const map = window.__map, overlay = window.__lb.overlay;
    const deck = overlay._deck;
    const canvas = map.getCanvas();
    const mapRatio = map.getPixelRatio();
    // In interleaved mode MapboxOverlay drops useDevicePixels (the map owns the canvas) and deck keeps its default,
    // true = window.devicePixelRatio, for its pixel-unit sizes and picking.
    const u = deck?.props?.useDevicePixels;
    const overlayRatio = u === true || u === undefined ? window.devicePixelRatio : u === false ? 1 : u;
    const cssToDevice = deck?.device?.canvasContext?.cssToDeviceRatio?.() ?? null;
    const vp = deck?.getViewports?.()[0];
    const w = canvas.clientWidth, h = canvas.clientHeight;
    let maxErr = 0;
    const samples = [];
    if (vp) for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.8], [0.8, 0.8], [0.3, 0.55], [0.7, 0.6]]) {
      const ll = map.unproject([fx * w, fy * h]);
      const p = map.project(ll);
      const q = vp.project([ll.lng, ll.lat, 0]);
      const err = Math.hypot(p.x - q[0], p.y - q[1]);
      samples.push(err);
      maxErr = Math.max(maxErr, err);
    }
    return {
      mapRatio, overlayRatio, cssToDevice, devicePixelRatio: window.devicePixelRatio,
      canvas: [canvas.width, canvas.height, canvas.clientWidth, canvas.clientHeight],
      deckCanvas: deck?.canvas ? [deck.canvas.width, deck.canvas.height] : null,
      vpSize: vp ? [vp.width, vp.height] : null,
      maxErr, samples,
    };
  });
}

/**
 * Geometry probe over the deck layers being drawn right now: for every SimpleMeshLayer, the lowest point of each
 * instance (mesh min z × scale + instance z) must be at ground level; for each tree crown, a trunk of the same tree
 * must be drawn and reach the crown. Runs in the page on the live layers, so it sees the LOD choices of this camera.
 */
export function geometryProbe(page) {
  return page.evaluate(() => {
    const layers = (window.__lb.overlay._deck?.props?.layers ?? []).flat(Infinity).filter(Boolean);
    const out = { layers: 0, instances: 0, floating: [], crownsWithoutTrunk: [], gaps: [], trees: { crowns: 0, trunks: 0, tiles: 0 } };
    const meshMinZ = (mesh) => {
      const v = mesh?.positions?.value ?? mesh?.attributes?.POSITION?.value ?? mesh?.attributes?.positions?.value;
      if (!v) return null;
      let mz = Infinity, Mz = -Infinity;
      for (let i = 2; i < v.length; i += 3) { mz = Math.min(mz, v[i]); Mz = Math.max(Mz, v[i]); }
      return [mz, Mz];
    };
    const trunksByTile = new Map(), crowns = [], accessor = [];
    for (const l of layers) {
      if (l.constructor?.layerName !== 'SimpleMeshLayer' || l.props.visible === false || !(l.props.opacity > 0)) continue;
      const mz = meshMinZ(l.props.mesh);
      const data = l.props.data;
      if (!mz || !data) continue;
      out.layers++;
      const id = l.id;
      const tree = /^trees-(trunk|round|cone)-(.+)$/.exec(id);
      if (data.attributes?.getPosition && data.attributes?.instanceModelMatrix) {
        // binary trees: instanceModelMatrix is a column-major 3×3 scale + translation; z scale at [8]
        const pos = data.attributes.getPosition.value, mat = data.attributes.instanceModelMatrix.value, n = data.length;
        if (tree) {
          const list = [];
          // (a negative z scale flips the mesh: saplings of 1.5–1.8 m get a crown height below zero in trees.ts dims())
          for (let i = 0; i < n; i++) { const a = mz[0] * mat[i * 12 + 8], b = mz[1] * mat[i * 12 + 8]; list.push({ lon: pos[i * 3], lat: pos[i * 3 + 1], z0: pos[i * 3 + 2] + Math.min(a, b), z1: pos[i * 3 + 2] + Math.max(a, b) }); }
          if (tree[1] === 'trunk') { trunksByTile.set(tree[2], list); out.trees.trunks += n; } else { crowns.push({ tile: tree[2], list }); out.trees.crowns += n; }
          out.instances += n;
          continue;
        }
      }
      if (Array.isArray(data)) {
        // accessor layers (Christmas trees and their stars, Wall pieces): evaluate getPosition / getScale / sizeScale
        const gp = l.props.getPosition, gs = l.props.getScale, ss = l.props.sizeScale ?? 1, gt = l.props.getTranslation;
        for (let i = 0; i < data.length; i++) {
          const d = data[i], ctx = { index: i, data, target: [] };
          const p = typeof gp === 'function' ? gp(d, ctx) : gp;
          const s = typeof gs === 'function' ? gs(d, { ...ctx, target: [] }) : gs;
          const t = typeof gt === 'function' ? gt(d, { ...ctx, target: [] }) : gt;
          const sz = (Array.isArray(s) ? s[2] : 1) * ss;
          const base = (p?.[2] ?? 0) + (t?.[2] ?? 0);
          out.instances++;
          accessor.push({ layer: id, index: i, lon: p?.[0], lat: p?.[1], z0: base + mz[0] * sz, z1: base + mz[1] * sz });
        }
      }
    }
    // an instance above the ground must rest on another one at the same spot (a star on its Christmas tree)
    for (const a of accessor) {
      if (Math.abs(a.z0) <= 0.25) continue;
      const kx = 111320 * Math.cos((a.lat * Math.PI) / 180);
      const onTop = accessor.some((b) => b !== a && Math.hypot((b.lon - a.lon) * kx, (b.lat - a.lat) * 110574) < 1.5 && b.z0 <= a.z0 + 0.05 && b.z1 >= a.z0 - 0.25 && Math.abs(b.z0) <= 0.25);
      if (!onTop && out.floating.length < 20) out.floating.push({ layer: a.layer, index: a.index, z0: +a.z0.toFixed(2) });
    }
    // every crown stands on a trunk of its own tree that reaches into it
    for (const { tile, list } of crowns) {
      const trunks = trunksByTile.get(tile);
      out.trees.tiles++;
      if (!trunks) { out.crownsWithoutTrunk.push({ tile, crowns: list.length }); continue; }
      // several trees can share a position (duplicate records): keep the tallest trunk there
      const top = new Map();
      for (const t of trunks) { const k = `${t.lon.toFixed(7)},${t.lat.toFixed(7)}`, o = top.get(k); if (!o || t.z1 > o.z1) top.set(k, t); }
      for (const c of list) {
        const t = top.get(`${c.lon.toFixed(7)},${c.lat.toFixed(7)}`);
        if (!t) { out.crownsWithoutTrunk.push({ tile, lon: c.lon, lat: c.lat }); break; }
        if (Math.abs(t.z0) > 0.05) { out.floating.push({ layer: `trees-trunk-${tile}`, z0: t.z0 }); break; }
        if (t.z1 < c.z0 - 0.01) { out.gaps.push({ tile, gap: +(c.z0 - t.z1).toFixed(2) }); break; }
      }
    }
    return out;
  });
}

/**
 * Ground-contact probe by rendering. For sampled tree crowns in view, something must be drawn between the tree's
 * ground point and its crown base: its trunk. The probe draws the frame twice with the base map hidden, once with only
 * the trunk layers (widened to >= 3 px, so a sub-pixel trunk still covers pixels) and once with no deck layers, reads
 * both back and looks for changed pixels in the thin screen rectangle under each sampled crown. Crowns hanging in the
 * air (no trunk layer for their tile, or trunks that stop short) leave the rectangle empty.
 * deck's picking would do the same, but on software GL its first pick compiles every picking shader (minutes).
 */
export function groundContactProbe(page, { samples = 40, minGapPx = 5, widen = true, hideStyle = true } = {}) {
  return page.evaluate(({ samples, minGapPx, widen, hideStyle }) => new Promise((resolve) => {
    const map = window.__map, overlay = window.__lb.overlay, deck = overlay._deck;
    const gl = map.painter?.context?.gl ?? map.getCanvas().getContext('webgl2');
    const vp = deck.getViewports()[0], ratio = map.getPixelRatio();
    const all = deck.props.layers.flat(Infinity).filter(Boolean);
    const crowns = all.filter((l) => /^trees-(round|cone)-/.test(l.id));
    const trunks = all.filter((l) => /^trees-trunk-/.test(l.id));
    // candidates: crowns whose base is >= minGapPx above their ground point on screen
    const cand = [];
    for (const l of crowns) {
      const pos = l.props.data.attributes.getPosition.value, n = l.props.data.length;
      for (let i = 0; i < n; i++) {
        const lon = pos[i * 3], lat = pos[i * 3 + 1], zc = pos[i * 3 + 2];
        const g = vp.project([lon, lat, 0]), c = vp.project([lon, lat, zc]);
        const gap = Math.hypot(g[0] - c[0], g[1] - c[1]);
        if (gap < minGapPx || g[0] < 10 || g[1] < 10 || g[0] > vp.width - 10 || g[1] > vp.height - 10) continue;
        cand.push({ layer: l.id, lon, lat, g, c, gap });
      }
    }
    cand.sort((p, q) => p.gap - q.gap);
    const step = Math.max(1, Math.floor(cand.length / samples));
    const pick = cand.filter((_, k) => k % step === 0).slice(0, samples);
    if (!pick.length) { resolve({ candidates: 0, checked: 0, hits: 0, misses: [] }); return; }
    // trunks widened to >= 1.5 px radius (metres per CSS pixel at the centre)
    const mpp = (40075016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
    const rMin = 1.5 * mpp;
    const wide = !widen ? trunks : trunks.map((l) => {
      const a = l.props.data.attributes, m = Float32Array.from(a.instanceModelMatrix.value);
      for (let i = 0; i < l.props.data.length; i++) { m[i * 12] = Math.max(m[i * 12], rMin); m[i * 12 + 4] = Math.max(m[i * 12 + 4], rMin); }
      return l.clone({ id: `${l.id}-probe`, data: { ...l.props.data, attributes: { ...a, instanceModelMatrix: { ...a.instanceModelMatrix, value: m } } }, pickable: false, opacity: 1 });
    });
    // hide the base map (all style layers but the background), freeze the deck layer list
    const style = !hideStyle ? [] : map.getStyle().layers.filter((l) => l.type !== 'background').map((l) => [l.id, map.getLayoutProperty(l.id, 'visibility') ?? 'visible']);
    for (const [id] of style) map.setLayoutProperty(id, 'visibility', 'none');
    const orig = overlay.setProps.bind(overlay);
    let mode = 'trunks';
    overlay.setProps = (p) => orig(p.layers ? { ...p, layers: mode === 'trunks' ? wide : [] } : p);
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    const read = () => new Promise((ok) => {
      let n = 0;
      const onRender = () => {
        if (++n < 3) { map.triggerRepaint(); return; } // let the new layer list reach the GPU
        map.off('render', onRender);
        const px = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        ok(px);
      };
      map.on('render', onRender);
      map.triggerRepaint();
    });
    (async () => {
      try {
        const t0 = performance.now();
        const withTrunks = await read();
        const t1 = performance.now();
        mode = 'none';
        const without = await read();
        const res = { candidates: cand.length, checked: 0, hits: 0, misses: [], ms: [Math.round(t1 - t0), Math.round(performance.now() - t1)] };
        for (const s of pick) {
          res.checked++;
          // the rectangle from 1 px above the ground point to 90 % of the way up to the crown base (device pixels;
          // readPixels rows run bottom-up)
          const yTop = s.g[1] + (s.c[1] - s.g[1]) * 0.9;
          const x0 = Math.floor((Math.min(s.g[0], s.c[0]) - 2) * ratio), x1 = Math.ceil((Math.max(s.g[0], s.c[0]) + 2) * ratio);
          const y0 = Math.floor(Math.min(s.g[1] - 1, yTop) * ratio), y1 = Math.ceil(Math.max(s.g[1] - 1, yTop) * ratio);
          let changed = 0;
          for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) {
            const o = ((H - 1 - y) * W + x) * 4;
            if (Math.abs(withTrunks[o] - without[o]) + Math.abs(withTrunks[o + 1] - without[o + 1]) + Math.abs(withTrunks[o + 2] - without[o + 2]) > 24) changed++;
          }
          if (changed > 0) res.hits++;
          else if (res.misses.length < 15) res.misses.push({ layer: s.layer, lon: +s.lon.toFixed(6), lat: +s.lat.toFixed(6), gapPx: +s.gap.toFixed(1), at: s.g.map((v) => Math.round(v)) });
        }
        resolve(res);
      } catch (e) { resolve({ error: String(e?.stack ?? e) }); }
      finally {
        overlay.setProps = orig;
        for (const [id, v] of style) map.setLayoutProperty(id, 'visibility', v);
        map.triggerRepaint();
      }
    })();
  }), { samples, minGapPx, widen, hideStyle });
}

/** Compare a PNG with its baseline (tests/e2e/baselines/<name>.png). Writes actual/diff into outDir on failure.
 *  E2E_UPDATE=1 (npm run test:visual:update) writes the baseline instead. */
export function compareBaseline(buf, name, { outDir, threshold = 0.12, maxDiffRatio = 0.006 } = {}) {
  const file = path.join(here, 'baselines', `${name}.png`);
  if (process.env.E2E_UPDATE === '1' || !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return { updated: true, ratio: 0 };
  }
  const a = PNG.sync.read(fs.readFileSync(file)), b = PNG.sync.read(buf);
  if (a.width !== b.width || a.height !== b.height) return { ratio: 1, reason: `size ${b.width}×${b.height} ≠ baseline ${a.width}×${a.height}` };
  const diff = new PNG({ width: a.width, height: a.height });
  const n = pixelmatch(a.data, b.data, diff.data, a.width, a.height, { threshold, includeAA: false });
  const ratio = n / (a.width * a.height);
  if (ratio > maxDiffRatio && outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, `${name}-actual.png`), buf);
    fs.writeFileSync(path.join(outDir, `${name}-expected.png`), fs.readFileSync(file));
    fs.writeFileSync(path.join(outDir, `${name}-diff.png`), PNG.sync.write(diff));
  }
  return { ratio, pixels: n };
}
