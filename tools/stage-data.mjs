// Copies the built transit index into dist/data/ so it ships as a static asset (Cloudflare) next to the web app.
import fs from 'node:fs';
const src = process.env.TRANSIT_INDEX || 'data/transit-index.json.gz';
if (fs.existsSync(src)) {
  fs.mkdirSync('dist/data', { recursive: true });
  fs.copyFileSync(src, 'dist/data/transit-index.json.gz');
  console.log(`staged ${src} → dist/data/transit-index.json.gz (${(fs.statSync(src).size / 1e6).toFixed(1)} MB)`);
} else {
  console.warn(`no transit index at ${src}: run npm run build-gtfs first (transit will show "loading")`);
}
