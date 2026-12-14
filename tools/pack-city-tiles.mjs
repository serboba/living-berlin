// Packs the baked 3D city (engine/, Living Boston's bake) into one tarball for a GitHub release, and pins it.
//   node tools/pack-city-tiles.mjs [tilesDir=data/city] [outDir=data/release]
// Writes <outDir>/city-tiles.tar.gz (top folder `city/`) and engine/cities/berlin/tiles.json:
//   { version, tag, url, sha256, bytes, files, built }
// The version is the bake's own (meta.json "v"), so a release tag names exactly one bake: city-tiles-<v>.
// Upload it with:  gh release create city-tiles-<v> data/release/city-tiles.tar.gz --prerelease ...   (see NOTES.md)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, basename, join, resolve } from 'node:path';

const REPO = process.env.CITY_TILES_REPO || 'serboba/living-berlin';
const dir = resolve(process.argv[2] || 'data/city'), out = resolve(process.argv[3] || 'data/release');
const metaFile = join(dir, 'meta.json');
if (!existsSync(metaFile)) { console.error(`no baked city at ${dir} (meta.json missing): bake it first (NOTES.md, "Engine migration")`); process.exit(1); }
const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
if (!meta.v) { console.error(`${metaFile} has no "v" (bake version)`); process.exit(1); }

// limits of Workers Static Assets: 20,000 files (Free plan; 100,000 on Paid), 25 MiB per file
let files = 0, bytes = 0, biggest = 0;
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n), s = statSync(p); if (s.isDirectory()) walk(p); else { files++; bytes += s.size; biggest = Math.max(biggest, s.size); } } };
walk(dir);
if (biggest > 25 * 1024 * 1024) { console.error(`a tile is ${(biggest / 1048576).toFixed(1)} MiB: Workers Static Assets refuses files over 25 MiB`); process.exit(1); }
if (files > 19000) console.warn(`warning: ${files} files; with the rest of dist/ this may pass the Workers Free plan's 20,000-file limit`);

mkdirSync(out, { recursive: true });
const tar = join(out, 'city-tiles.tar.gz');
// reproducible: sorted names, no timestamps or owners, so the same bake packs to the same bytes
execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-cf', tar.replace(/\.gz$/, ''), '-C', dirname(dir), '--transform', `s,^${basename(dir)},city,`, basename(dir)], { stdio: 'inherit' });
execFileSync('gzip', ['-n', '-f', '-6', tar.replace(/\.gz$/, '')], { stdio: 'inherit' });

const sha256 = await new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(tar).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', no); });
const tag = `city-tiles-${meta.v}`;
const pin = { version: meta.v, tag, url: `https://github.com/${REPO}/releases/download/${tag}/city-tiles.tar.gz`, sha256, bytes: statSync(tar).size, files, built: meta.built ?? null };
writeFileSync('engine/cities/berlin/tiles.json', JSON.stringify(pin, null, 2) + '\n');
console.log(`packed ${files} files (${(bytes / 1e6).toFixed(1)} MB, largest ${(biggest / 1e6).toFixed(1)} MB) → ${tar} (${(pin.bytes / 1e6).toFixed(1)} MB)`);
console.log(`pinned ${tag} in engine/cities/berlin/tiles.json`);
