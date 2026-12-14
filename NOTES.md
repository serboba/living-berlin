# NOTES

Running log for agent sessions. Newest entries first.

## Session 2 (2026-12-13): redesign, weather atmosphere, 15 more live layers

The user asked for a much more attractive UI, real weather effects, and every free data source we can find.
Specialised sub-agents built these in parallel; I integrated, tested and committed them.

**Look and feel**
- Custom MapLibre style (`web/src/map/`): night/day palette from the **real sun position**, procedurally lit
  windows at night, glowing roads, weather-graded lighting (overcast, fog, wet streets).
- New HUD (`web/src/ui/`): brand/clock/weather card, live stat strip, layer dock grouped Move/City/Nature/Sky
  with pins and filters, info card for any clicked object, radar timeline, camera presets, a guided tour, 2D toggle.
- Weather atmosphere (`web/src/layers/atmosphere*`): 3D clouds driven by the real cloud cover, rain/snow particles
  driven by radar intensity, fog, lightning flashes on thunderstorms.
- Transit: 3D vehicles in BVG line colours, the network drawn with line colours, a trip card with the stop list and live delay.

**Plug-in feeds.** Adding a layer no longer needs `main.ts` edits:
- server: drop a Connector (or an array) as the default export of `server/src/feeds/<name>.ts` → served at `/api/feeds/<id>`;
- web: drop `() => LayerController` as the default export of `web/src/layers/feeds/<name>.ts` (auto-loaded by `import.meta.glob`).
- Files starting with `_` are shared helpers and aren't loaded. See `web/src/layers/feeds/README.md`.

| Layer | Source | Live check (Sun 13 Dec, ~19:00) |
|---|---|---|
| Aircraft | adsb.lol (ODbL) | 10 airborne, 9 on the ground |
| Roadworks & incidents (off by default) | VIZ Berlin `api.viz.berlin.de` | 183 closures, 173 roadworks |
| E-scooters & bikes (off by default) | Dott GBFS, Call a Bike via MobiData BW | 5,088 scooters, 677 Call a Bike stations |
| Food & drink open now | OSM via Overpass (`maps.mail.ru` mirror) + `opening_hours` | 6,072 of 16,692 places open |
| Christmas + weekly markets | berlin.de GeoJSON (CC BY) + OSM | 14 of 21 in-season Christmas markets open |
| Landmarks | Wikidata (CC0) + Wikipedia extracts (CC BY-SA) | 180 landmarks |
| River levels & locks | PEGELONLINE | 20 gauges, 9 lock pairs |
| Air quality | Berlin BLUME / UBA | 15 stations |
| Power mix | Energy-Charts (Fraunhofer ISE) | 66.7 % renewable |
| ISS & satellites | CelesTrak TLEs + satellite.js, `wheretheiss.at` fallback | passes computed client-side |
| Weather warnings | DWD via Bright Sky | 2 minor (frost, icy surfaces) |
| Weather, clouds | Bright Sky / Open-Meteo ICON | Open-Meteo returns 429 at times → falls back to Bright Sky |

Checks: `npx tsc` clean, `npx vitest run` 55/55, production build OK, all 18 connectors live, no page errors.

**Rejected sources:** Blitzortung (terms forbid reuse), Autobahn API "meldungen" (no licence stated),
VIZ traffic detectors (not live), parking occupancy (no open feed).

**To double-check:** the EAQI thresholds in `server/src/feeds/air.ts`; adsb.lol keyless quota (~500 requests/day):
without a key the plane feed polls every 3 min and positions are extrapolated in between; `ADSB_LOL_API_KEY` → 15 s.

**Gotchas:** satellite.js needs `worker.format: 'es'` in the Vite config; deck.gl `ArcLayer` can't draw a perfectly
vertical arc (beams are nudged 7 m); `CollisionFilterExtension` draws nothing in interleaved mode (own declutter pass).

**Hosting:** moved to Cloudflare, see below.

## Bug hunt (2026-12-13, session 2)

Deployed via Cloudflare's Git integration (production branch `claude/wonderful-faraday-bocns0`). The user reported that
tapping vehicles showed no details and "a lot of bugs". Fixed the tap bug, then five agents tested the live app area by
area (transit, HUD/mobile, feed layers, backend, map/atmosphere). ~35 fixes; highlights:
- Taps: binary-attribute layers (vehicles, planes) never opened cards; 12 px tap radius; vehicles win over food points.
- Mobile: landscape layout, shorter card with a pinned Follow button, follow-cam keeps the vehicle above the card,
  links in cards, bigger touch targets, pixel ratio capped at 2 (iPhone was rendering at 3×), loader can't hang.
- Transit: vehicles appear from the timetable even if the realtime API fails; stale delays dropped after 20 min;
  GTFS-RT updates without stop_sequence (protobufjs reports 0) skipped; clock-offset and poll-overlap fixes.
- Hub: failed connectors retry within 5 min; no early/empty alarms; stalled alarm chain re-armed by requests;
  surrogate-safe chunking; index build time shipped as `dist/data/transit-built.txt`; `.node-version` = 22.
- Layers: comment-only opening hours no longer "open"; radar says snow when it snows; live bike cards; per-frame
  data rebuilds removed (rivers, landmarks, markets, space); clouds at high pitch; radar-only precipitation grades the map.
Open: Call a Bike dock counts are synthetic upstream; some OSM markets tagged 24/7; fog barely visible at night;
weekly timetable refresh needs a rebuild (push or "Retry deployment") without the GitHub secrets.

## Cloudflare port (2026-12-13, session 2)

The user chose Cloudflare over Fly.io. Layout:

```
Browser ──/assets, /data/transit-index.json.gz──▶ Workers Static Assets (dist/)
   │
   └─/api/*──▶ Worker (cf/worker.ts) ──▶ Hub Durable Object (cf/hub.ts, one instance, location hint weur)
                                          • polls all 18 connectors with alarms, each on its own interval
                                          • SQLite storage: connector caches (OSM, landmarks, TLEs) + last data of
                                            every connector polled ≥ 60 s, in ≤ 500k-char chunks
                                          • sleeps after 10 min without API requests; the next request wakes it and
                                            gets the persisted data at once while fresh data is fetched
```

- **Transit moved into the browser.** The index takes ~100 MB of heap once parsed, too close to a Durable Object's
  128 MB. A Web Worker (`web/src/transit/engine.worker.ts`) downloads the gzip index (4.3 MB, a static asset built
  weekly in CI), polls `/api/transit/rt` every 15 s and runs the same engine (`shared/transit-engine.ts`). The RT
  wire format (`shared/rt.ts`) only carries predictions from 15 min ago to 20 min ahead: ~40 KB gzipped instead of
  ~700 KB for the whole feed, and identical vehicle positions/delays in a side-by-side check. A trip card fetches
  that trip's full update list from `/api/transit/rt/trip/<key>`. Device clock skew is corrected from the `Date` header.
- **One API for both hosts.** `server/src/core/api.ts` answers every `/api/*` path; the Node server
  (`npm run dev`, local development and the Dockerfile) and the Durable Object both call it.
- **Feeds stay plug-ins.** Workers can't list a folder, so `tools/gen-feed-registry.ts` writes
  `server/src/feeds/_registry.ts` (runs before dev, build, test and `wrangler deploy`; a test fails if it's stale).
- **Storage:** connectors use `core/store.ts` (sync read/write of named text); files on Node, Durable Object
  SQLite on Cloudflare.
- **Verified locally in workerd** (`wrangler dev`) against the live feeds: all 18 connectors OK (Overpass +
  `opening_hours`, the 50 s landmarks build and protobuf decoding all run in the Workers runtime), 909 vehicles
  moving / 855 with live delays, trip detail OK. Not yet verified on Cloudflare's network (no token in this session).
- Cost estimate: one Durable Object alarm every ≤ 30 s while someone watches (~90k alarms/month if watched 24/7,
  well inside the Workers Paid allowance), plus one DO request per client poll.
- Fly.io config removed (`fly.toml`); the Dockerfile still builds a self-hostable Node image.
- Gotchas: workerd only sends `Accept-Encoding` when asked, and Bright Sky's `format=plain` returns 400 without it
  (now set in `getJson`/`getBytes`); the engine used Node's `Buffer` (replaced with `atob`).

## Status (2026-12-13, session 1)

Phase 0 and Phase 1 are built and tested against the live feeds. **The app is not deployed yet:** this
session had no `FLY_API_TOKEN` (see "Needs human"). Everything else for the MVP check is done.

- Public URL: _not deployed yet_ (now targeting Cloudflare Workers: `living-berlin.<subdomain>.workers.dev`)
- Live test, Sunday 13 Dec 2026, 17:45 CET (local server and Docker image capped at 1 GB):
  - Transit: ~1,030 vehicles on the map (U-Bahn ~105, S-Bahn ~120, tram ~140, bus ~630, regional ~37),
    ~980 of them with live delay predictions from the VBB GTFS-RT feed (7,229 trip updates in the feed).
    Spot check at Alexanderplatz: trams on the tram streets, U-Bahn at the U station.
  - Bikes: 1,090 nextbike stations, ~5,850 bikes (2,700 at stations, 3,100 free-floating).
  - Radar: 25 frames (2 h past + 2 h forecast, 5 min steps), light rain over Berlin at the time.

## Living DC: what we took and what we didn't

Studied `asbadatala/living-dc` at commit `76cb756` (2026-12-12).

- **Stack:** Three.js with hand-written shaders (not MapLibre/deck.gl), plain Node HTTP server (`tsx`, no framework),
  `better-sqlite3` for history, Server-Sent Events at 1 Hz to the browser, Vite for the web app. Node 22.
- **City data:** an offline "bake" (Python + `uv`, OSM/Overture/LiDAR/official 3D) produces ~200 MB of custom binary
  tiles, published as a release asset and downloaded on boot (`tools/get-city.sh`, `deploy/fly-entrypoint.sh`).
  A new city is a folder under `cities/<id>/` (`city.json`, `bake.json`, adapters, registry).
- **Connector pattern ("adapters"):** one file per feed default-exporting `defineAdapter({ id, intervalMs, poll })`,
  auto-discovered; rules: never fabricate, provider timestamps, stable ids, polite polling, bounded payloads,
  clip to city bounds, a generic User-Agent with no personal details.
- **Deploy:** single Fly machine (`iad`, shared CPU, 1 GB), Dockerfile with a build stage, `/data` volume for the
  baked tiles and SQLite, health check on `/healthz`, rolling deploys.

**Deviation (deliberate):** we use the CLAUDE.md default stack (MapLibre GL + deck.gl + OpenFreeMap) instead of forking
living-dc's Three.js engine. Reasons: its map needs the multi-GB bake (Geofabrik, Overture, elevation tiles: hosts not on
our allowlist, 4 GB RAM, `uv`), and it has no GTFS-RT TripUpdates → position estimation, which is the core of this
project. We kept its patterns: plain Node HTTP server run with `tsx`, one connector module per feed with an interval,
"never fabricate / stale instead of fake", a generic User-Agent, a single Fly machine with `/healthz`, and the
Dockerfile shape. Revisit for Phase 3 (official 3D buildings) if we want their renderer.

## Architecture as built

```
server/src/main.ts                 HTTP: /api/status, /api/radar, /api/bikes, /api/transit/{vehicles,routes,trip/:key}, static dist/
server/src/core/connector.ts       Connector interface (CLAUDE.md §3) + Runner (independent intervals, stale detection)
server/src/connectors/*.ts         brightsky-radar (5 min), nextbike (60 s), vbb-gtfsrt (30 s)
server/src/transit/engine.ts       timetable + RT → positions (see below)
server/src/transit/service.ts      loads data/transit-index.json.gz; rebuilds weekly in a memory-capped child process
tools/build-gtfs.ts                GTFS zip → compact index (streams the 450 MB stop_times.txt)
shared/                            geo helpers, index types, mode colours
web/                               Vite + MapLibre + deck.gl (MapboxOverlay, interleaved)
tests/engine.test.ts               service-day/DST and interpolation/delay tests (vitest)
```

**GTFS index.** Keeps the 231k of 278k trips that stop inside the Berlin bbox. Trips are deduplicated into 7.9k stop
patterns (route, shape, headsign, stops, each stop's distance along the shape) and 23k time profiles (offsets from the
first departure); calendars become 367-day bitsets. Shapes are simplified (Douglas–Peucker, 2 m). 4.3 MB gzipped, ~35 s
to build, ~500 MB peak RSS with a 448 MB heap cap. 46,760 trips have no shape: they move on straight lines between stops.
466 stop projections land more than 150 m from their shape (logged on every build).

**Positions.** Every request (cached 2 s): for yesterday's and today's service days, take trips whose service bit is
set and whose time window covers now; apply GTFS-RT (VBB sends predicted absolute times for every stop, keyed by
`trip_id` + `start_date`; the last known delay is carried forward, times kept monotonic); find the segment or dwell,
interpolate distance along the shape. The server returns each vehicle at `t0` and `t0 + 6 s`; the browser
interpolates linearly between them every frame and polls every 5 s. Delay shown = predicted − scheduled arrival at
the next stop. Canceled trips are hidden; vehicles outside the Berlin bbox are dropped.

## Gotchas found

- **VBB GTFS-RT returns 403 to a default User-Agent** (curl/undici). Send a meaningful UA (we use
  `living-berlin/0.1 (+repo URL)`) and accept gzip. Node's fetch does both once the UA is set.
- The CLAUDE.md GTFS URL now 307-redirects to `https://unternehmen.vbb.de/gtfs`; fetch follows it. ~87 MB.
- VBB GTFS-RT contains only TripUpdates (no VehiclePositions, no alerts), ~7k trips, for today and tomorrow.
  All trip ids matched the static feed of 2026-12-10.
- Bright Sky radar with `format=plain` **requires** `Accept-Encoding: gzip/br/zstd` (HTTP 400 otherwise). Grid is
  RADOLAN 1 km; `geometry` is NW, SW, SE, NE; row 0 is north. We use `distance=60000` (121×121 grid).
- MapLibre GL **v6** breaks deck.gl's `MapboxOverlay` (it reads `map.transform._nearZ`). Pinned `maplibre-gl@^5`.
- OpenFreeMap Liberty starts `building-3d` at z14; we lower it to z13, hide the flat `building` layer and default
  missing heights to 10 m.
- Docker Hub rate-limited this session (429); local builds used `mirror.gcr.io/library/node:22-slim`. The Fly builder
  is not affected.

## Blocked hosts

None. All hosts answered from this session (network was unrestricted). For a **Limited** allowlist, add these
to CLAUDE.md §8.1 (and the deploy host, if it filters egress):

```
maps.mail.ru
www.berlin.de
query.wikidata.org
en.wikipedia.org
de.wikipedia.org
gbfs.api.ridedott.com
api.mobidata-bw.de
api.viz.berlin.de
luftdaten.berlin.de
luftdaten.umweltbundesamt.de
api.energy-charts.info
celestrak.org
api.wheretheiss.at
```

CelesTrak reset connections from this sandbox at times; the space layer falls back to cached TLEs / wheretheiss.at.

## Needs human

1. **Cloudflare deploy (one time), easiest way: Cloudflare's Git integration, no token needed.**
   Dashboard → Workers & Pages → Create → **Import a repository** → connect GitHub → `serboba/berlin-experimental`.
   Settings: production branch `main` (or this branch); build command `npm run build-gtfs && npm run build`;
   deploy command `npx wrangler deploy`; variable `NODE_VERSION=22`. Use Workers, not Pages: Pages can't host the
   Durable Object. Workers Paid ($5/month) is still needed. The timetable is rebuilt on every build, so it only
   refreshes when a build runs (any push, or "Retry deployment" in the dashboard), about weekly is enough.

   **Alternative: deploy from GitHub Actions with a token.** Production runs on Cloudflare Workers (see "Cloudflare port" above). This session
   has no Cloudflare token, so nothing is deployed yet. Deploys run from GitHub Actions (`.github/workflows/ci.yml`):
   every push to `main`, plus a weekly run that rebuilds the timetable. To switch it on:
   - Cloudflare plan: **Workers Paid ($5/month)**. The free plan's 10 ms CPU limit per invocation is too small for
     decoding GTFS-RT (~7,000 trip updates) and the daily OpenStreetMap processing.
   - Dashboard → My Profile → API Tokens → Create token → template **"Edit Cloudflare Workers"** (your account, all zones
     or none). Copy the token and your **Account ID** (Workers & Pages overview, right sidebar).
   - GitHub → Settings → Secrets and variables → Actions → add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
   - Create `main` from this branch (or merge it). The workflow builds the GTFS index, builds the app and runs
     `wrangler deploy`. The app appears at `https://living-berlin.<your-subdomain>.workers.dev`; record it here.
   - Optional: `npx wrangler secret put ADSB_LOL_API_KEY` for 15 s plane updates.
   Agent sessions don't need the token: CI deploys.

2. **Optional keys** (not needed to run): `ADSB_LOL_API_KEY` (faster plane polling), a Ticketmaster key (events
   layer), DB FaSta key (station lift/escalator status). Store as secrets, never in the repo.

## Next

- Deploy (needs the two GitHub secrets above), record the URL, run the MVP check (load < 5 s, three live layers).
- Measure real-GPU frame rate; consider a binary (typed-array) transit index to cut the 4.3 MB download and parse time.
- Next roadmap items: trees, traffic glow, LoD2 buildings.
- Ideas noted while building: show tunnels (U-Bahn is drawn at street level), use VBB line colours for U/S lines,
  draw route shapes on hover, persist the index on a volume to skip the boot rebuild.

## Focus views, tutorial, layers sheet (Dec 2026)
- Right rail: All / Bus / Tram / U-Bahn / S-Bahn / Bikes / Layers / More. Choosing a view dims the city (see-through buildings, faint roads) and enlarges the focused vehicles with a glow ring.
- The forecast strip at the top is gone; the stats only count moving things.
- Phone layers sheet: swipe down, backdrop tap or ✕ closes it.
- First-visit tutorial in 6 steps with Next/Skip (localStorage `lb-tour-done`; `?tour` forces it).
- Fixed: the counter animation showed "-32 Vehicles" when a rAF timestamp came before t0.
- Observed: at ~23:00 Berlin time the VBB GTFS-RT feed returned 200 with 35 bytes (0 trips). The app falls back to timetable-only positions ("no live data"). This is an upstream issue, not our bug.

## Articulated vehicles (Dec 2026)
- Every vehicle is drawn as a chain of cars on the real track (a kinematic chain). The engine's snapshot now also
  returns the track under each train (`tracks`/`trackOff`, opt-in), and the client places each car's front and rear on
  that polyline every frame, so trains bend through curves.
- Consists are in `shared/transit.ts` `consistFor`: U1–U3 8 × 12.5 m, U4 4 × 12.5 m, large-profile 6 × 16 m,
  S-Bahn 6 × 18.4 m, regional 5 × 26.8 m, Metro trams 5 sections (others 4), articulated M/X buses, double-deckers on
  100/200/300/M19/M29.
- New lofted meshes: a cab car (sloped windscreen) and a middle car, with window pillars, door seams and a rounded roof.
  Cabs and middle cars share one instance buffer (cabs first), so the layers are `transit-vehicles` and `transit-vehicles-mid`.
- Found and fixed: VBB shapes detour to each stop's platform pole and back (~30k spikes, mostly S-Bahn/bus/regional).
  `despikeShapes` drops them at index load (~130 ms), which also removes zig-zags from the drawn network and twitching at stops.
- Debug hook: `window.__transit.vehicles()`.

## Traffic, look, card (Dec 2026)
- Simulated street traffic (`layers/feeds/traffic.ts`, `_traffic-sim.ts`): cars on OSM main roads from the base map's
  vector tiles, density by Berlin local time (quiet at night, peaks 07:30–08:30 and ~17:00, lower at weekends), head- and
  taillights after dusk. Clearly labelled "Simulated", not live (no open floating-car data exists, §4.8). Capped at 2,200 cars.
  Re-reading roads after a pan costs ~20–150 ms; if it stutters, skip tertiary below z14 or spread over idle time.
- Brighter transit colours (HSL remap in `vivid()`), new window textures, contact-shadow layer, plaster day palette.
- Follow camera fixed (eased in lon/lat; screen-space steering ran away near the horizon). Phone card is a 38% sheet.
- Bike share starts off. Stat strip removed. Tutorial has a "Planes overhead" step.

## Transit search and stations (Dec 2026)
- Search (rail button at the top, or "/"): stations and lines as you type, a live departures board per station (next
  ~60 min, 24 rows, live delay where the GTFS-RT window covers the trip, else "timetable"; mode filter chips; refresh
  every 15 s; tap a running departure to open its vehicle card) and a line view (stops of the main pattern per direction,
  flip button, vehicles at/approaching each stop with delays, the line highlighted on the map and the others dimmed).
  Phone: bottom sheet (56 % height, tap the handle for 86 %); desktop: panel on the left.
- Computed in the transit worker (`shared/transit-search.ts`, ops `search`, `departures`, `line`, `stations`). Lookup
  tables are built on first use (~120–140 ms on the real index): stop poles grouped into ~4,900 stations by cleaned
  name within 650 m, "X/Y" stops merged into station X when within 450 m (bus stops around Alexanderplatz, Hermannplatz).
  Per call on the real index (Node): search 2–14 ms, departures ~5 ms (13 ms first call), line 1–6 ms.
- Normalisation folds case, umlauts (ä/ae → a), ß/ss → s and "straße" → "str", so "Straußberger" finds Strausberger Platz.
- Rail replacement buses (bus routes named U6, S41, …) show as "SEV U6" / "Replacement bus (SEV)", after the real line.
- Stations layer (`layers/feeds/stations.ts`): BVG U/S markers from zoom 12, names from 14 (CPU declutter), tram/bus
  stops as dots from 15.5 (earlier in Tram/Bus focus views), names on hover; a tap opens the departures board.
- `TransitEngine.times()` is public now (used by the search).

## pages.dev front door (Dec 2026)

Goal: a nicer public URL, living-berlin.pages.dev. A Pages project can't run the Hub Durable Object, so the app stays
the `living-berlin` Worker and `pages/` is only a forwarder: `pages/functions/[[path]].ts` passes every request to the
Worker through a service binding (`APP` → `living-berlin`, see `pages/wrangler.jsonc`). No second build: the Worker
still serves the site (assets fallback in cf/worker.ts) and /api/*. Tested locally with `wrangler pages dev` against
`wrangler dev`: /, /api/status, /data/* and /healthz all forward.

One-time setup (human, Cloudflare dashboard):
1. Workers & Pages → Create → Pages → Connect to Git → `serboba/living-berlin`.
2. Project name `living-berlin` (this sets the subdomain; it can't be changed later).
3. Production branch: the branch the Worker deploys from. Build command: leave empty. Build output directory:
   `public`. Root directory (advanced): `pages`.
4. Save and deploy. The `APP` service binding comes from pages/wrangler.jsonc; if the dashboard doesn't pick it up,
   add it under the Pages project → Settings → Bindings → Service binding: name `APP`, service `living-berlin`.
If the name `living-berlin` is refused because the Worker already uses it, rename the Worker in ../wrangler.jsonc
(e.g. `living-berlin-app`) and the `service` in pages/wrangler.jsonc to match. The Hub then starts empty once; it
only caches feeds.

Cost: every request is also a Pages Function invocation (free plan: 100k/day, shared with Workers), so a visit counts
roughly twice. A custom domain on the Worker avoids that and enables edge caching.
