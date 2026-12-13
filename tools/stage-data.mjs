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
