// The picture shown when a link to Living Berlin is shared: 1200 × 630 JPEG, title and description over a still of
// the live map. Adapted from Living Boston tools/dev/social.mjs (MIT, © 2026 Living Boston contributors).
//
//   node tools/social.mjs <still.png> [focus, as CSS object-position, default "50% 50%"]
//
// Take the still from the real app (e.g. Playwright at 1600 × 840, interface hidden with H, night or golden hour over
// Mitte, vehicles running). Writes web/public/social.jpg (Vite copies it to the site root). Needs Playwright:
// PLAYWRIGHT=/path/to/playwright/index.mjs if it isn't resolvable from here.
import { readFileSync, statSync } from 'node:fs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const bg = process.argv[2], focus = process.argv[3] ?? '50% 50%';
if (!bg) { console.error('usage: node tools/social.mjs <still.png> [focus]'); process.exit(1); }
const data = (f, type) => `data:${type};base64,` + readFileSync(f).toString('base64');
const font = data(new URL('../node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-wght-normal.woff2', import.meta.url).pathname, 'font/woff2');
const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1200, height: 630 } });
await p.setContent(`<style>@font-face{font-family:M;src:url(${font});font-weight:200 900}*{margin:0}
body{width:1200px;height:630px;background:#070b14;color:#f6f8fc;font-family:M,system-ui,sans-serif;position:relative;overflow:hidden}
img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:${focus}}
.g{position:absolute;inset:0;background:linear-gradient(10deg,#05080fe8 6%,#05080f80 34%,#05080f00 62%)}
.t{position:absolute;left:58px;right:58px;bottom:52px}
.k{display:inline-flex;align-items:center;gap:10px;font-size:19px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#ffb547;text-shadow:0 1px 10px #000c}
.k i{width:10px;height:10px;border-radius:50%;background:#5fe0b3;box-shadow:0 0 12px #5fe0b3}
h1{font-size:92px;font-weight:720;line-height:1;letter-spacing:-.025em;margin-top:12px;text-shadow:0 2px 30px #000a,0 0 4px #0007}
p{font-size:28px;font-weight:450;margin-top:16px;color:#f6f8fcec;max-width:900px;line-height:1.3;text-shadow:0 1px 14px #000d,0 0 3px #0009}</style>
<img src="${data(bg, bg.endsWith('.png') ? 'image/png' : 'image/jpeg')}"><div class=g></div>
<div class=t><span class=k><i></i>Live · open data</span><h1>Living Berlin</h1><p>U-Bahn, S-Bahn, trams, buses and planes moving in real time over a 3D city.</p></div>`);
await p.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
await p.waitForTimeout(300);
const out = new URL('../web/public/social.jpg', import.meta.url).pathname;
for (const q of [86, 80, 74, 68]) {
  await p.screenshot({ path: out, type: 'jpeg', quality: q });
  if (statSync(out).size <= 300_000) break;
}
await b.close();
console.log(out, Math.round(statSync(out).size / 1024) + ' KB');
