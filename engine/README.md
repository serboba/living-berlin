# engine/ — Living Berlin's 3D renderer (from Living Boston)

This folder is the client of **Living Boston** (https://github.com/RealMithrandir/living-boston, MIT,
"Copyright (c) 2026 Living Boston contributors", see [LICENSE](LICENSE)): its Three.js renderer with hand-written
shaders, AO, bloom, AgX grading and shadows, its live layers and cards, and its worldwide bake recipe, with Berlin's
city config. It runs as a second app of Living Berlin at **/3d/**; the MapLibre/deck.gl app stays at /.

Taken from Living Boston: `web/` (index.html, src/, static/), `shared/{city,geo,model,units}.ts`, `tools/bake.sh`,
`tools/city.sh`, `tools/bake/` (Python bake), `cities/berlin/{city,bake}.json`. Left out: its Node server
(SSE, better-sqlite3), the Boston and Seattle cities, dev and film tools.

## What changed for Living Berlin

| Living Boston | Here |
|---|---|
| `Live` store fed by `EventSource('/api/stream')` | `Live` takes a `LiveSource`; [`web/src/berlin/source.ts`](web/src/berlin/source.ts) polls our Worker's `/api/feeds/<id>`, `/api/weather`, `/api/clouds` through **adapters** and produces the same `Delta` snapshots |
| `/api/sources`, `/api/near`, `/api/predictions`, `/api/history/*` | answered in the browser by [`web/src/berlin/api.ts`](web/src/berlin/api.ts): sources from the adapters, "nearby" from the live store; departures and playback are off (live only) |
| tiles served by the Node server with `Content-Encoding: gzip` | tiles are plain static files at `/city/*.gz`; [`web/src/berlin/city-files.ts`](web/src/berlin/city-files.ts) `cityFetch()` inflates them |
| app at `/` | `base: '/3d/'` ([`web/vite.config.ts`](web/vite.config.ts)), built into `dist/3d/`; tiles stay at `/city/` |
| default city boston | default city berlin |

## Adding a live feed

One file in `web/src/berlin/adapters/`, default export `defineAdapter({...})` (see [`adapter.ts`](web/src/berlin/adapter.ts)
and the two examples, `aircraft.ts` and `weather.ts`). It names our Worker endpoints it reads, a poll interval, and a
`map()` from the envelopes (`{ updated, stale, error, data }`) to the engine's `Entity` / `CityEvent` / env readings
(`shared/model.ts`). Files starting with `_` are helpers. Adapters never call upstream APIs: the Worker polls those.

## Tiles

The bake (Python, ~26 min) never runs in a deploy. It is published as a GitHub prerelease `city-tiles-<bake version>`
(asset `city-tiles.tar.gz`), pinned in [`cities/berlin/tiles.json`](cities/berlin/tiles.json), and
`tools/fetch-city-tiles.mjs` (run by `npm run build:engine`) puts it into `dist/city/`. Locally the tiles live in
`data/city/` (gitignored).

```sh
# bake (needs uv; writes ../data/city)          # pack + pin a bake
cd engine && TILES_DIR=../data sh tools/bake.sh   node tools/pack-city-tiles.mjs data/city data/release
```

## Develop

```sh
npm run dev:server     # the classic API on :8787 (or VITE_API=https://living-berlin.pages.dev)
npm run dev:engine     # http://localhost:5174/3d/, tiles from data/city
npm run typecheck:engine
```
