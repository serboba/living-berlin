// Copies the built transit index (and its build time) into dist/data/ so it ships as a static asset (Cloudflare) next to the web app.
import fs from 'node:fs';
const src = process.env.TRANSIT_INDEX || 'data/transit-index.json.gz';
if (fs.existsSync(src)) {
  fs.mkdirSync('dist/data', { recursive: true });
  fs.copyFileSync(src, 'dist/data/transit-index.json.gz');
  // Its build time, read by the Cloudflare Hub when the deploy doesn't set TRANSIT_BUILT (Cloudflare's Git integration),
  // so browsers fetch a new index (?v=<built>) after each deploy instead of a cached old one.
  fs.writeFileSync('dist/data/transit-built.txt', String(Math.round(fs.statSync(src).mtimeMs)));
  console.log(`staged ${src} → dist/data/transit-index.json.gz (${(fs.statSync(src).size / 1e6).toFixed(1)} MB)`);
} else {
  console.warn(`no transit index at ${src}: run npm run build-gtfs first (transit will show "loading")`);
}

// Tree tiles (tools/build-trees.ts) → dist/data/trees/. Optional: without them the trees layer says "not built".
const trees = process.env.TREES_DIR || 'data/trees';
if (fs.existsSync(`${trees}/index.json`)) {
  fs.rmSync('dist/data/trees', { recursive: true, force: true });
  fs.cpSync(trees, 'dist/data/trees', { recursive: true });
  const files = fs.readdirSync('dist/data/trees');
  const bytes = files.reduce((s, f) => s + fs.statSync(`dist/data/trees/${f}`).size, 0);
  console.log(`staged ${trees} → dist/data/trees (${files.length} files, ${(bytes / 1e6).toFixed(1)} MB)`);
} else {
  console.warn(`no tree tiles at ${trees}: run npm run build-trees first (the trees layer will say "not built")`);
}
// Official 3D buildings pilot (tools/build-buildings3d.ts): copy data/buildings3d/*.bin.gz + index.json if built.
const b3d = process.env.BUILDINGS3D_DIR || 'data/buildings3d';
if (fs.existsSync(`${b3d}/index.json`)) {
  fs.mkdirSync('dist/data/buildings3d', { recursive: true });
  let bytes = 0;
  for (const f of fs.readdirSync(b3d)) {
    if (f !== 'index.json' && !f.endsWith('.bin.gz')) continue;
    fs.copyFileSync(`${b3d}/${f}`, `dist/data/buildings3d/${f}`);
    bytes += fs.statSync(`${b3d}/${f}`).size;
  }
  console.log(`staged ${b3d} → dist/data/buildings3d (${(bytes / 1e6).toFixed(1)} MB)`);
} else {
  console.warn(`no 3D buildings at ${b3d}: run npm run build-buildings3d (the base map keeps the OSM extrusions)`);
}
