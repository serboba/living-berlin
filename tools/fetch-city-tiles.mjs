// Puts the baked 3D city into dist/city/ for the engine app at / (run by `npm run build:engine`, after the Vite builds).
//
// The tiles are too slow to bake in a deploy (~26 min of Python). Where they come from, first match wins:
//   1. CITY_TILES_DIR, if set (another folder of baked tiles).
//   2. engine/cities/berlin/city/ (tracked in git: the production source, since this repo can't publish releases).
//   3. data/city/ (gitignored: a local bake not yet committed).
//   4. the GitHub release pinned in engine/cities/berlin/tiles.json (tools/pack-city-tiles.mjs; .github/workflows/
//      bake-city.yml): download, check its sha256, unpack into data/city/.
// Then copy the folder → dist/city/.
// Any failure only warns: the classic app at /classic/ still deploys, and / says the city files could not be loaded.
// SKIP_CITY_TILES=1 skips the step; DIST_DIR points at another dist/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const warn = (m) => { console.warn(`\n⚠  city tiles: ${m}\n   The classic app is unaffected; /3d/ will show "The city files could not be loaded".\n`); process.exit(0); };
if (process.env.SKIP_CITY_TILES === '1') warn('skipped (SKIP_CITY_TILES=1)');

const pin = JSON.parse(readFileSync('engine/cities/berlin/tiles.json', 'utf8'));
const dist = resolve(process.env.DIST_DIR || 'dist'), dest = join(dist, 'city');
const versionOf = (d) => { try { return JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8')).v ?? null; } catch { return null; } };
const candidates = process.env.CITY_TILES_DIR ? [resolve(process.env.CITY_TILES_DIR)] : [resolve('engine/cities/berlin/city'), resolve('data/city')];
const found = candidates.find((d) => versionOf(d));
const src = found ?? resolve('data/city'); // the release unpacks here
const sha = (f) => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', no); });

async function download(url, file) {
  // curl first: it honours HTTPS_PROXY and retries; Node's fetch is the fallback where there is no curl
  const c = spawnSync('curl', ['-fsSL', '--retry', '3', '--retry-delay', '2', '-o', file, url], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (c.status === 0) return;
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} for ${url}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(file));
}

try {
  let have = versionOf(src);
  if (have) console.log(`city tiles: using ${src} (${have})${have !== pin.version ? `; the pinned release is ${pin.version}` : ''}`);
  if (!have) {
    const cache = resolve('data', `city-tiles-${pin.version}.tar.gz`); mkdirSync(resolve('data'), { recursive: true });
    if (!existsSync(cache) || (await sha(cache)) !== pin.sha256) {
      console.log(`city tiles: downloading ${pin.url} (${(pin.bytes / 1e6).toFixed(0)} MB)`);
      const t0 = Date.now();
      try { await download(pin.url, cache + '.part'); } catch (e) { rmSync(cache + '.part', { force: true }); throw e; }
      renameSync(cache + '.part', cache);
      console.log(`city tiles: downloaded in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    const got = await sha(cache);
    if (got !== pin.sha256) { rmSync(cache, { force: true }); throw new Error(`checksum mismatch for ${pin.tag} (got ${got})`); }
    rmSync(src + '.new', { recursive: true, force: true }); mkdirSync(src + '.new', { recursive: true });
    execFileSync('tar', ['-xzf', cache, '-C', src + '.new', '--strip-components=1']);
    rmSync(src, { recursive: true, force: true }); renameSync(src + '.new', src);
    have = versionOf(src);
    if (have !== pin.version) throw new Error(`the release unpacked to version ${have}, expected ${pin.version}`);
  }
  if (!existsSync(dist)) throw new Error(`${dist} does not exist: run the Vite builds first`);
  rmSync(dest, { recursive: true, force: true });
  cpSync(src, dest, { recursive: true });

  // Cache the tiles for a day (the engine asks for them with ?v=<bake>, and meta.json with no-cache), with CORS so a
  // build with VITE_CITY_BASE on another origin can read them. Workers Static Assets reads dist/_headers (the rest of it
  // comes from engine/web/static/_headers).
  const hf = join(dist, '_headers'), headers = existsSync(hf) ? readFileSync(hf, 'utf8') : '';
  if (!/^\/city\/\*$/m.test(headers)) appendFileSync(hf, `${headers && !headers.endsWith('\n') ? '\n' : ''}/city/*\n  Cache-Control: public, max-age=86400\n  Access-Control-Allow-Origin: *\n`);

  let files = 0, biggest = 0;
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n), s = statSync(p); if (s.isDirectory()) walk(p); else { files++; biggest = Math.max(biggest, s.size); } } };
  walk(dist);
  console.log(`city tiles: ${have} in dist/city · dist/ now holds ${files} files (Workers Free plan limit 20,000), largest ${(biggest / 1048576).toFixed(1)} MiB (limit 25)`);
  if (files > 20000) console.warn('⚠  dist/ has more than 20,000 files: a Workers Free plan deploy will be refused (Paid allows 100,000)');
} catch (e) {
  warn(e instanceof Error ? e.message : String(e));
}
