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
   Settings: production branch `main` (or this branch); build command `npm run build-gtfs && npm run build-trees && npm run build` (trees: see "Trees from Baumbestand Berlin");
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

3. **Traffic: VIZ live data shipped, ask VIZ later (owner's decision 2026-12-14).** The viz.berlin.de Impressum
   allows reuse "nur zu privaten Zwecken" without the operator's consent; the WFS states no licence. The owner chose to
   ship the live "Verkehrslage" (credited to VIZ / SenMVKU / VMZ / HERE) and email VIZ (MDH@SenUVK.berlin.de /
   VIZ-Redaktion@SenMVKU.berlin.de) later. If VIZ objects, set `DISABLE_CONNECTORS=^viz-traffic$` (anchored, so
   `viz-traffic-net` keeps running) — note the section geometry in `viz-traffic-net` is VIZ data too. Roadworks
   (`viz-roadworks.ts`) is in the same position.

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

## Live positions (BVG radar via transport.rest, Dec 2026)
Measured Mon 14 Dec 2026, 01:35–01:50 CET (night service; VBB GTFS-RT was stale at the time, feed time ~90 min old).
- **Source:** `https://v6.bvg.transport.rest/radar` (bvg-rest 6.0.3 by Jannis R / derhuerst, wrapping the HAFAS API of
  the BVG app). No key. Rate limit **100 req/min (burst 200)**; every URL is cached 30 s upstream (`x-cache`).
  No data licence is stated on the site or in the API docs (code is ISC; data is whatever the BVG app shows). It is a
  free best-effort community service, not an official BVG/VBB open-data product: **human to confirm this use is OK**
  before relying on it in production. Credited in `STATIC_CREDITS` and the connector attribution (deduplicated).
- **What it is (honest):** *not raw GPS.* HAFAS radar positions are HAFAS's own interpolation of the timetable plus
  its realtime prognosis along the route polyline. Evidence: matched positions lie on our GTFS shapes within 1 m
  (median; p95 2 m) — real GPS would scatter several metres off the centreline — and the gap to our timetable estimate
  equals HAFAS's reported delay (60 s late → ~50 s behind, 180 s → ~230 s). Within a stop-to-stop segment HAFAS moves
  vehicles linearly by time, like our engine. The prognoses themselves come from BVG's AVL (vehicle location) system,
  so delays are measured, but positions between stops are interpolated. The app labels them "Position: live (BVG
  radar, HAFAS)" vs "estimated from timetable"; the credits note "not GPS" stays true.
  Benefit: HAFAS realtime keeps working when the VBB GTFS-RT feed is empty/stale (as at night), and it reflects
  HAFAS's latest prognosis rather than our 30 s GTFS-RT snapshot. During the day the offsets vs GTFS-RT-based estimates
  should be small (not measured yet: re-check daytime with `scratchpad/radar/scripts/proto.mts`-style comparison).
- **Coverage:** one call over the whole Berlin bbox returned 175–199 vehicles at night (bus 140, tram 23, S 11, RE 1;
  no U-Bahn on a Sunday night); `results=5000` was not capped. Daytime size/caps unknown: the connector uses a 2 × 2 grid
  (4 calls / 30 s = **8 req/min**) and switches to 3 × 3 (18 req/min) if a tile ever returns `results` (1000) rows.
  Response ~6.5 KB/vehicle uncompressed (≈ 1.1 MB for the city at night; daytime ~1,000–1,500 vehicles → ~10 MB
  across the 4 tiles, parsed one tile at a time). The compact wire is ~200 B/vehicle (37 KB at night).
- **Matching HAFAS → GTFS** (`shared/realtime-positions.ts`, in the transit worker, ~30–75 ms): HAFAS trip ids
  (`1|127968|3|86|13122026`) have nothing in common with GTFS trip_ids, so each movement is matched on the timetable:
  same mode + line name, and ≥ 2 of its stopovers (last departed, next, …, terminus) must be a stop of the candidate
  trip within 350 m with the same planned time ± 90 s. Ties are skipped. Result at night: **181–186 of 182–188
  matched (97–99 %)**, 0–2 ambiguous, 1 without a GTFS candidate. The live point is projected onto the trip's shape
  (±3 km around the estimate, so loops snap to the right side; rejected if > 250 m off the track).
- **Engine:** `snapshot(..., live)` adds a per-trip distance offset (live − estimate at the fix time), so the vehicle
  keeps the timetable's pace between fixes (dead reckoning) and articulated cars still follow the track. Offsets are
  blended in (≤ 12 m/s + ⅓ of the gap per snapshot) so a fix slides the vehicle instead of teleporting it; fixes older
  than 90 s fade back to the estimate. Trips HAFAS reports with all remaining stops cancelled are hidden (radar does not
  list fully cancelled trips, so this only catches partial-to-end cancellations; GTFS-RT CANCELED still applies).
- Debug: `__transit.live()` → `{ vehicles, live, estimated, cancelledHidden, info: { match stats, … } }`;
  `__transit.vehicles()` rows carry `live`. Local check in workerd (wrangler dev): 162 of 185 drawn vehicles live.
- Possible follow-up: when GTFS-RT has no prediction, show HAFAS's delay in the card (the row carries it).

## Berlin Wall layer and "Near me" card (Dec 2026)
- **Berlin Wall** (`layers/feeds/wall.ts`, server `feeds/berlin-wall.ts` → `/api/feeds/berlin-wall`, off by default,
  City group; loaded the first time it is switched on). Course: the **official Geoportal Berlin dataset "Verlauf der
  Berliner Mauer, 1989"** (WFS `https://gdi.berlin.de/services/wfs/berlinermauer`, found via the GDI CSW catalogue;
  traced from aerial photos of 25 April 1989 by the Forum für Geschichte und Gegenwart e.V.; **dl-de/zero-2.0**). Four
  feature types, GeoJSON in EPSG:4326 straight from the WFS: border wall 159.7 km (116 lines, plus 2 "Unterwassergrenze"
  pieces), inner wall/fence 179.4 km, political border where it left the wall 42.9 km, 67 border-strip polygons.
  Memorials: one Overpass query (maps.mail.ru) for memorial sites, museums, watchtowers, remnants, steles/crosses for the
  dead, filtered (Stolpersteine, the medieval/customs walls, Nazi-era "auf der Flucht erschossen" plaques and generic
  "Grenz…" things far from the course are dropped) → 104 places; 15 headline sites get their English Wikipedia lead
  (de article → en via langlinks). Payload 167 KB raw / 49 KB gzip. Rebuilt weekly (cached like the landmarks).
- Look: glowing ground band + crisp line along the border wall, the wall as a translucent 3.6 m extrusion (one quad per
  segment) with a pale top line from z≈13.6, inner wall faint, political/water border dashed, the strip as a faint floor,
  memorial points by kind with labels (declutter order 1) and cards; tapping the line gives a Berlin Wall card.
- Overpass answered 504 once (transient; it worked 20 s later). The connector keeps last week's memorials when Overpass
  fails and still serves the WFS course.
- **Near me** (`ui/nearby.ts`, `ui/nearby-pick.ts`, `ui/nearby.css`), in the More menu ("What’s near me"). Browser
  geolocation; without it (denied/timeout/unsupported) or outside Berlin it uses the map centre and says so. Shows the
  weather, the 3 nearest stations (a U/S/regional station is swapped in if none of the 3 has one) with their next 3
  departures (transit worker `search`/`departures`, refreshed every 30 s), nearest bikes/scooters, food open now, the
  nearest landmark with its Wikipedia lead, and a Wall memorial if that layer is loaded. Rows come from the layers' own
  caches via a new optional `LayerController.nearby(lon, lat, limit)` (implemented in bikes, sharing, food, landmarks,
  wall). Tap a station → its departures board; tap anything else → its card (its layer is switched on) and the map flies
  there. Phone: 52 % bottom sheet (tap the handle for 86 %), hidden while a card is open and restored when it closes.
- **Aerial photos 1953** (`layers/feeds/wall-aerial.ts`, off by default, City group): Geoportal Berlin WMS
  `luftbild_1953_22`, layer `c_luftbilder_1953_22_raster` (dl-de/zero-2.0), as a MapLibre raster source (greyscale,
  85 % from z13, under the 3D buildings); the Wall line card points to it. Checked the catalogue for something closer to
  1989: the 1984/1985/1989/1990/1991 flights (`luftbild_1989_04`, `luftbild_1989_10`, `luftbild_1990_12`, …) are only
  footprint/photo-centre indexes in the WMS, no imagery; the only pre-2002 raster mosaics are 1928 (sparse) and 1953;
  orthophotos start in 2002. Tiles come straight from gdi.berlin.de (like the base map); if that load matters, proxy
  and cache them in the Worker. No opacity slider yet.
- Needs a server restart/redeploy to serve `/api/feeds/berlin-wall` (new connector in the generated feed registry).

## Real traffic data (Dec 2026)
What exists, verified with real requests on 2026-12-14 (~01:40 Berlin):
- **LIVE: VIZ "Verkehrslage" (level of service per directed road section)** — `api.viz.berlin.de/geoserver/mdh/ows`
  WFS layer `mdh:vmzlos-step` (found via the Masterportal config behind viz.berlin.de/verkehr-in-berlin/verkehrslage).
  ~19,600 sections, 18,372 inside Berlin, fields `los` (3 free, 2 heavy/zähflüssig, 1 slow/stockend, 0 jam, 7 closed),
  `speedavg`, `freeflowspeed`, `strkat_1`. Values changed between two fetches 2 min apart (11k of 19k sections), so it
  is live (~1–2 min). No timestamp field: we track "last changed" ourselves. Data basis VMZ Berlin / HERE; the CSW
  record says "no access restrictions" but names **no licence** → see Needs human. Note: `/geoserver/mdh/wfs` is 403,
  `/ows` works. `mdh:los-vmz` / `mdh:inrixosm` (INRIX) exist but all values are null.
- **Static: Verkehrsmengen DTVw 2023** — `gdi.berlin.de/services/wfs/verkehrsmengen_2023`, `dtvw2023kfz`: 8,337 links,
  `str_name`, `dtvw_kfz` (Mon–Thu vehicles / 24 h, both directions). Licence dl-de/zero-2.0 (from GetCapabilities).
- **Detectors (Verkehrsdetektion) are NOT live**: the SensorThings server `api.viz.berlin.de/FROST-Server-TEU`
  (276 counting sites, 5-min/hour streams) has no observation after 2025-07-01; the archive
  `mdhopendata.blob.core.windows.net/verkehrsdetektion` (linked from api.viz.berlin.de/daten/verkehrsdetektion) has
  monthly hourly CSVs only up to 2025-06. WFS `mdh:teudtv` / `mdh:teustandorte` give yearly DTV per site (unused).
  `daten.berlin.de` still 403 from this sandbox (not needed).

Built:
- `server/src/feeds/viz-traffic.ts`: `viz-traffic-net` (daily, cached in the store): section geometry (delta-encoded
  1e-5°) + per-section name/DTVw from the nearest parallel DTVw link (≤ 25 m; 14,973 of 18,372 matched) — 1.24 MB JSON,
  ~390 kB gzipped, downloaded once by the browser. `viz-traffic` (every 3 min, CSV without geometry, ~140 kB gz
  upstream): one LOS char + one speed per section aligned with the network, ~73 kB JSON / 16 kB gz. If upstream gids
  stop matching, the network is rebuilt at once (max once an hour). Shared types/codec/index: `shared/traffic.ts`.
- `traffic.ts`: glow along every section by live LOS (free faint green → heavy yellow-green → slow amber → jam red,
  closed magenta; slow/jam get a pulsing core), visible from z9.5, pickable: card with road name, LOS, live speed vs
  free flow, "measured" time, yearly DTVw, direction. Cars stay simulated but each OSM road piece is matched to the live
  section per direction (≤ 20 m, heading within 45°; results cached per edge key): cars/km = DTVw × time-of-day share /
  2 / live speed (k = q/v, capped at 120/lane/km), cars drive at the live speed, none spawn on closed sections. Roads
  without a match use the old class-based simulation. HUD: "Live (N road sections) + simulated cars" while the feed is
  fresh, otherwise "Simulated" with the DTVw baseline glow. Debug: `__traffic.stats()`, `__traffic.nearest('0')`.
- Needs a server restart / redeploy (new connectors in the generated feed registry).
- Follow-up (same day, ~02:40 Berlin): re-tested the connectors with tsx against the real upstream (network rebuilt
  in 2.5 s: 18,372 sections, 14,973 with a DTVw link out of 8,303; live: 16,281 free, 1,610 heavy, 170 slow, 7 jam,
  212 closed, 92 without value). Browser test (frozen build, endpoints served from that connector output): HUD "Live
  (18,280 road sections) + simulated cars", card e.g. "Werderscher Markt · Slow, stop-and-go · 24 km/h, free flow
  50 km/h · 6,000 vehicles per weekday". Changes: the card says "Live as of" (when our server last saw a value
  change; the feed has no timestamp) instead of "Measured"; if the server keeps fetching but no section changed for
  30 min, the layer treats the feed as frozen and falls back to the DTVw baseline ("Simulated", with the reason).
  Licence: see Needs human 3 (VIZ Impressum: public reuse needs consent unless official Land Berlin information).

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

## Polish: link previews, shareable camera, provenance, keys, ambient mode, plane easing, licences (Dec 2026)
Ported from Living Boston (MIT; header comments credit it where code follows it closely).
- **Link previews**: Open Graph + Twitter card tags in `web/index.html`; `web/public/social.jpg` (1200×630, < 300 KB),
  made by `tools/social.mjs <still.png>` from a Playwright still of the real app (night over Mitte, interface hidden with
  H). `og:url`, `og:image` and `twitter:image` are absolute (`https://living-berlin.pages.dev/…`, Facebook/LinkedIn/
  Slack ignore relative ones), plus a canonical link; change them if the public URL moves. The Vite build copies
  `social.jpg` to the site root (checked in a build).
- **Shareable camera** (`web/src/ui/permalink.ts`): `#lat,lon,zoom,bearing,pitch`, read before the map is created,
  rewritten with `history.replaceState` 0.7 s after `moveend`; not while following or in ambient mode (fly-through and
  follow move the camera every frame, so the debounce never fires then anyway). MapLibre's own `hash: true` is off;
  its old `#zoom/lat/lon/bearing/pitch` links still open. A pasted hash in an open tab flies there. Tests: `tests/permalink.test.ts`.
- **Provenance**: `Selection.basis` (`observed | estimated | scheduled | simulated`) + `Selection.asOf` (ms epoch);
  the card shows a chip "Estimated · 12 s ago" (`ui/card.ts`, styles in `ui/polish.css`). Set in: transit (always
  estimated: timetable + GTFS-RT, and the BVG/HAFAS radar positions are HAFAS estimates, not GPS), aircraft (observed,
  age of the fix), bikes + sharing (observed), rivers + air (observed, measurement time), space (estimated from orbital
  elements), food + markets (scheduled: listed hours). Landmarks have none (reference data). Not yet set by layers owned
  by other sessions: traffic (simulated / observed for VIZ sections), trees, buildings3d, viewpoints. Wall and
  wall-aerial are historical reference data (no chip, like landmarks); stations open the departures board, no card.
  Credits panel: "Independent project. Not affiliated with …" + link to DATA_LICENSES.md.
- **Keys**: `M` ambient, `H` hide the interface (the map attribution stays), both in the `?` list; typing in inputs
  is untouched (the HUD handler already skips INPUT/TEXTAREA).
- **Ambient mode** (`ui/ambient.ts`, `M` or More → Ambient mode): HUD fades out, fullscreen if allowed; every 25–31 s
  one shot: follow a U-Bahn/S-Bahn/tram near Mitte (the normal follow cam + slow bearing drift), track a plane below
  4.5 km within 26 km, or orbit a camera preset; caption bottom-left (kicker, title, subtitle refreshed each second).
  Any key/click/tap/scroll ends it. `ambientActive()` keeps the URL hash quiet.
- **Planes** (`layers/feeds/aircraft.ts`): no more glide-then-dead-reckon. The drawn plane flies on at its reported
  speed and is pulled toward fix + velocity × age with 1 − e^(−1.6·dt) (Living Boston `fleet.ts`); heading and height
  ease too; snaps only when > 6 km off or invisible. The age is capped at 25 s with a fast (keyed, 15 s) feed. Without
  a key fixes are 180 s apart, so the cap there is one interval + 15 s (≤ 195 s): a 25 s cap would park every plane
  in mid-air for 2.5 min and then jump it 30 km. After the cap the plane settles on its target ("held at the last
  estimate" in the card). Aircraft also got `selectionFor(hex)` (ambient mode uses it).
- **DATA_LICENSES.md** at the repo root, linked from the README and the credits panel.

## Guided tours, viewpoints & sunset (Dec 2026)
- **Tours** (rail → More → "Tours & viewpoints"): Berlin Wall & Cold War, Museum Island & Mitte, Kreuzberg & the
  Spree, Tiergarten to Kurfürstendamm (4–6 stops each, data in `shared/tours.ts`). Each stop: a slow cinematic flight
  to a per-stop shot (zoom/pitch/bearing), then a gentle orbit while reading (pauses 6 s after a touch); the Wikipedia
  lead (first sentences) + page image + "More on Wikipedia"; Prev / Auto (28 s per stop, progress bar) / Next,
  ←/→ keys, Esc closes (the tour keeps its place; reopening resumes). Route + numbered stops drawn on the map.
- **How to get to the next stop**: under ~900 m it says "Walk about N min". Otherwise the transit worker's `search('', near)`
  for both stops → `rankRides` (direct lines serving a station ≤ 700 m from each stop, scored by walk + wait + ride) →
  `line()` for the direction and number of stops → `departures()` for the next departure in that direction (headsign =
  terminus or any stop after the target, so short-turn trips count). Lines with no departure in 90 min are skipped in
  favour of one that runs (night); a tap opens that station's live board. Refreshes every 30 s.
- **Viewpoints** (`layers/feeds/viewpoints.ts`, group City, on by default): Fernsehturm, Klunkerkranich, Siegessäule,
  Panoramapunkt, Reichstag dome, Teufelsberg, Oberbaumbrücke, Park am Gleisdreieck. A tap (or the list in the tours
  panel) opens the viewpoint card: "Sunset in 23 min" / "Golden hour now" / "Twilight now" / "Sunrise 08:12" from
  `map/sun.ts` (same code as the lighting; sunrise/sunset = −0.833°, golden hour < 6°, checked against the almanac for
  14 Dec: 08:11 / 15:53 within 5 min), indicative hours from OSM `opening_hours`, and **Look from here**:
  `map.calculateCameraOptionsFromCameraLngLatAltRotation` puts the camera at the viewing height (TV tower 203 m) looking
  along a curated bearing towards the skyline, pitch 77°.
- **Text source**: new connector `server/src/feeds/tour-wiki.ts` → `/api/feeds/wikipedia-tours` (25 Wikipedia REST
  summaries, sequential with 350 ms pauses, weekly cache in the store, retries 429). Browsers never call Wikipedia's API;
  thumbnails load from thumb/upload.wikimedia.org, each with a "Photo: Wikimedia" link to its file page (author and
  licence). Logos are dropped (Fernsehturm, Jewish Museum have a logo as page image). Klunkerkranich has no article:
  one factual line and its OSM position.
- **Wrangler/Node must be restarted** (and `npm run gen`, which `dev`/`build`/`test` run anyway) to pick up the new feed.
- Credits: the connector's attribution (Wikipedia CC BY-SA 4.0, photo licences on file pages) + STATIC_CREDITS
  "Viewpoint opening hours: © OpenStreetMap contributors (ODbL), indicative only".
- Headless note: in this sandbox's Chromium, thumb.wikimedia.org images were sometimes blocked (ERR_BLOCKED_BY_ORB,
  likely a rate-limit page); the panel then just shows no photo.
- **Wall tour → Wall layer**: `Tour.layer` (only the Wall tour: `'wall'`). Starting it switches the Berlin Wall layer on
  (leaving a focus view first); ending the tour or starting another switches it off again, but only if the tour turned it on.
- Night: when the next departure is further away than the walk, "Walk about N min, quicker than waiting" comes first.
- Viewpoint sun line is a countdown both ways ("Sunset in 4 h 10 min" / "Sunrise in 5 h 22 min") with clock times below.
- Desktop: the layers column is hidden (CSS `:has`) while the tours panel is open, so the panels don't stack.
- Pure helpers live in `web/src/ui/tour-data.ts`: the earlier `web/src/data/tours.ts` was **git-ignored** (`data/`).
- Verified (14 Dec, 02:45 local, against wrangler :8790 which already serves `/api/feeds/wikipedia-tours`): Wall tour
  switches the layer on, transit hints from the live timetable (S1 Nordbahnhof → Friedrichstr.), Fernsehturm card +
  Look from here (203 m), 0 browser requests to Wikipedia's API, no console errors, desktop + phone.

## Official 3D buildings, Mitte pilot (LoD2, Dec 2026)

Pilot only (roadmap item stays unchecked). Layer "Official 3D buildings" (group City, on by default):
`web/src/layers/feeds/buildings3d.ts`. Builder: `tools/build-buildings3d.ts` (`npm run build-buildings3d`). Tests:
`tests/buildings3d.test.ts`.

- **Source:** "3D-Gebäudemodelle im Level of Detail 2 (LoD 2)", SenSBW Berlin, ATOM feed
  `https://gdi.berlin.de/data/a_lod2/atom/` (925 tiles of 1 × 1 km, `LoD2_<E km>_<N km>.zip`, CityGML 1.0, EPSG:25833 +
  DHHN2016, **dl-de/zero-2.0**, credited in STATIC_CREDITS). Untextured, and the roofs are generalised standard forms.
  **Textured model:** only through the "Berlin 3D-Downloadportal" (businesslocationcenter.de/berlin3d-downloadportal),
  which showed "Wartungsarbeiten … steht derzeit nicht zur Verfügung" on 2026-12-14. The GDI catalogue (CSW) has no
  other mesh or texture dataset. Not usable for now.
- **Pipeline** (pure Node, no native tools, ~2–3 min, about 110 MB of downloads, about 2.5 MB output):
  1. OpenFreeMap z13/z14 building features around the bbox → which OSM features to hide (a feature is hidden when
     ≥ 50 % of its area lies inside the pilot bbox `13.372,52.5115 – 13.4165,52.5255`). LoD2 buildings follow that split,
     so there are no doubled or missing buildings at the edge.
  2. Download the 24 km tiles (~4.6 MB zip each, ~55 MB XML), parse Wall/Roof/Ground surfaces (Closure surfaces skipped;
     bridges, function 53001_*, skipped), drop each building to its own lowest ground vertex (the map has no terrain).
  3. Earcut per planar polygon (with holes), flat normals, exact UTM33→WGS84 (Krüger) → metres around each km tile's
     centre, quantised Int16 at 1/32 m; per vertex: normal + kind (wall/flat/pitched), seed, height, landmark material.
  4. One `<E>_<N>.bin.gz` per tile + `index.json` (counts, origins, the OSM ids to hide); raw zips deleted.
  Landmarks: Fernsehturm (LoD2 is an 18 m stub → lathe of the real profile with sphere and antenna), Berliner Dom
  (drum + copper dome + lantern added), Reichstag glass dome added (lit at night), Brandenburger Tor
  (sandstone/copper), Rotes Rathaus (brick). Ids are cadastral gml:ids.
- **Result:** 19 tiles, 5,170 buildings, 259k triangles, **2.47 MB gzip** (raw XML ~1 GB). Renders as 19 draw calls of one small custom deck.gl
  layer (METER_OFFSETS), lit with MapLibre's fill-extrusion formula from `map.getLight()` (same sun azimuth, colour and
  intensity, vertical gradient). By night it copies MapLibre's pattern path (unlit navy walls + procedural lit windows,
  floodlit landmarks). OSM `building-3d`/`building-roof` get a `['!', ['match', ['id'], ids…]]` filter while the layer
  is on (reversible, idempotent; `building-ao` contact shadows stay). Ground-aligned, no z-fighting (OSM hidden).
- **Gotchas:** (1) `vite preview` proxies `/data` to `VITE_API`, so files placed under the frozen build's `data/` are
  never served. For local tests, serve `data/buildings3d` in front of the API (a tiny proxy) or stage into `dist/data`.
  (2) A host without the tiles answers `index.json` with the SPA's index.html; the layer now says "Not built on this
  server: OSM extrusions shown" instead of "offline · 3D model unavailable". (3) The OSM hide list uses
  OpenFreeMap feature ids, which can change when OpenFreeMap re-renders the planet (weekly). After that some pilot
  blocks may show both models until the tiles are rebuilt, so rebuild together with the GTFS (weekly).
  (4) `earcut`, `pbf`, `@mapbox/vector-tile` are used through maplibre-gl's dependencies, not listed in package.json.
- **Production build:** `data/` is gitignored, so Cloudflare's build has no tiles unless it makes them. Build command:
  `npm run build-gtfs && (npm run build-buildings3d || true) && npm run build` (stage-data copies `data/buildings3d` into
  `dist/data/buildings3d`). The `|| true` keeps a deploy going if gdi.berlin.de is down; the layer then falls back to OSM.
  For CI (`.github/workflows/ci.yml`) add the same step before `npm run build`. Alternative: commit the 2.5 MB output
  under a tracked folder and point `BUILDINGS3D_DIR` at it (no network at build, but the OSM ids go stale, see (3)).
- **Scaling to all of Berlin (Needs human decision):** 925 tiles ≈ 4.3 GB zips / ~45 GB XML to stream (one tile at a
  time, ~5 s each → ~80 min, fine for a weekly CI job, too slow for every Cloudflare build). Output is about 480 B per
  building × ~550k buildings ≈ **150–270 MB gzip** in ~900 files. That fits Workers static assets (≤ 25 MiB per file,
  20k files), but R2 behind the Worker (or a custom domain) is the better home: cache headers, no re-upload per deploy.
  Client work needed: load km tiles by view (≈ 3–9 tiles near the camera), a far LOD (keep OSM extrusions or a
  prism-only LoD1 beyond ~2 km), and hide OSM by the extent of the loaded tiles instead of an id list (an id `match` with ~100k
  ids is too big). Optional ~30–40 % smaller tiles with Living Boston's delta + zigzag + byte-plane codec
  (`tools/bake/codec.py`, MIT) before gzip.

## Streets that look like streets (Dec 2026)

Complaint: roads looked like OSM's yellow/white highway lines. Road drawing now lives in `web/src/map/roads.ts`
(`buildRoadLayers(palette)` → `under` / `streets` / `labels`, spliced into `layers.ts`):
- **Real widths.** From z13.5 every width is in metres at Berlin's latitude (`px/m = 2^z / 47652`, exponential
  base-2 zoom interpolation, so streets scale with the buildings). Carriageway kerb to kerb: motorway 25 m, trunk 22,
  primary 18, secondary 14, tertiary 11, residential 8, service 4.5 (driveways/alleys 3.2); a one-way major road is
  taken as one half of a dual carriageway (motorway 15, primary 11, ...). Sidewalks (the casing) 1.4–4.5 m per side.
- **Materials.** Asphalt grey per class from the palette (warm light grey by day, near-black slate at night, it
  relights and gets wetter/snowier with `applyWeather`); a lighter sidewalk casing and a thin kerb line; white lane
  edges, dashed centre lines and motorway lane dividers fade in from z16–16.3; pedestrian areas and footways in pale
  paving, cycle tracks reddish, steps in kerb stone; tram tracks (OMT `transit/tram`, present in the tiles) as a pair of
  steel-grey rails at 1.435 m gauge from z15; bridges get a deck fill (`class=bridge` polygons), a blurred drop shadow
  and are drawn again on top; tunnels are a faded dashed ghost. Night: warm lamp light pooled on the asphalt
  (`road-lamp`/`bridge-lamp`, hidden in focus views) plus the old zoomed-out sodium glow.
- **Zoomed out (< z13)** only a quiet network colour (`roadLowMajor`/`roadLowMinor`), sub-pixel to ~2 px wide, so the
  transit lines stay the hero; colours cross-fade to asphalt between z12.8 and z14.6.
- Labels: minor streets from z16, pedestrian streets from z17, bigger roads first (`symbol-sort-key`); day street ink a
  bit darker for contrast on grey asphalt.
- Order is unchanged: all road layers sit below the building layers and below deck (transit uses `beforeId` = first
  symbol layer). Layer count is about the same as before (22 vs 20); `*_construction` classes are still not drawn.
- New palette keys: `roadLowMajor/roadLowMinor/roadCycle/casingLow/kerb/roadMark/roadMarkOpacity/tramRail/bridgeShadow`
  (also muted in `focus.ts`). `applyBerlinTheme` now detects our style by `road-fill`.
- Checked: style validates (style-spec `validateStyleMin`) for night/dusk/golden/day; before/after screenshots at
  Alexanderplatz z17, Unter den Linden z16, Bergmannkiez z18, Karl-Marx-Allee z17.5, overview z12, day and night.
  Render time in headless SwiftShader was within noise of the old roads (A/B build of the same tree).

## Trees from Baumbestand Berlin (Dec 2026)

- **Data**: WFS `https://gdi.berlin.de/services/wfs/baumbestand`, layers `strassenbaeume` + `anlagenbaeume`,
  Datenlizenz Deutschland – Zero 2.0. `npm run build-trees` (`tools/build-trees.ts`) pages through both as gzipped
  CSV (only the 10 columns we use, `SORTBY=gisid`, 50k rows/page, 1.5 s pause): ~20 requests, **~27 MB download,
  ~80 s**, nothing raw is kept. EPSG:25833 → 4326 with our own UTM inverse (`shared/trees.ts`, < 1 cm vs the server's
  own transform). Result 14 Dec: **962,544 trees, 917 species** (deciduous 895k, conifer 52k, larch-type 2.5k).
- **Tiles**: `data/trees/` = `index.json` (62 kB: grid, species table, per-tile counts) + **520 gzip tiles,
  7.4 MB total, largest 84 kB** (fixed grid 0.02° × 0.0125°, ≈ 1.4 km; 10 bytes/tree struct-of-arrays, format in
  `shared/trees.ts`). `tools/stage-data.mjs` copies them to `dist/data/trees/`; without them the layer says
  "Tree data not available" and nothing else breaks. `data/` is git-ignored, so tiles are **not committed**.
- **Layer** (`web/src/layers/feeds/trees.ts`, group Nature): from zoom 13.8 (fade-in to 14.2) it loads only the ≤ 20
  tiles in view within ~3 km of the centre (≤ 4 parallel, LRU of 64). Instanced `SimpleMeshLayer`s per tile: trunk
  (from z14.6) + round crown (broadleaf) or tiered cone (conifer), sized by real height / crown diameter / girth (with
  estimates when missing), low-poly LOD below z15.6, flat shading baked into vertex colours (`material: false`).
  Colours follow the date in Berlin: in December broadleaf crowns are see-through bare twigs, conifers stay green,
  larch/dawn redwood bare; dimmed at night with the theme's daylight. Hover = species label; tap = card (German +
  botanical name, planted year + age, height, crown, girth, street/park tree, source) via `select`/`setSelected`.
- **Perf**: tile decode + instance buffers 1–75 ms per tile (once); `deckLayers()` < 0.4 ms per frame; 9 tiles ≈ 33.5k
  trees ≈ 27 draw calls, ~1 M triangles at z15.4. In headless SwiftShader (CPU rendering, loaded machine) the frame
  rate dropped from 1.1 to 0.8 fps with trees on (~30 %); not measurable on a real GPU here.
- **Production build**: the Cloudflare Workers build command must become
  `npm run build-gtfs && npm run build-trees && npm run build` (Workers Builds keep no cache of `data/`, so that is one
  full WFS download per deploy: fine for occasional deploys, the WFS is built for bulk downloads, but wasteful).
  The GitHub Actions deploy caches `data/trees` per month and runs `npm run build-trees -- --max-age-days 30`, so
  it downloads about once a month. The data set changes a few times a year; monthly is plenty.

## Landmark photos (Wikimedia Commons), 14 Dec 2026

- **What**: landmark cards (museums, churches, monuments, palaces …) show the place's main photo at the top, with
  "Photo: <author>, <licence> via Wikimedia Commons" under it (author → file page, licence → licence deed).
- **Server**: `server/src/feeds/city-landmarks.ts` gets `photo` (and `website`, Wikidata P856) per landmark from a new
  helper `server/src/feeds/_commons.ts` (reusable by other feeds, e.g. tours): one small SPARQL query
  (`VALUES` of the ~180 picked Q-ids → P18 image + P856) and Commons `action=query&prop=imageinfo&iiprop=url|extmetadata`
  in POST batches of 50 titles (`maxlag=5`, 429/503 + Retry-After honoured, 1 s between batches). Budget: **1 SPARQL +
  4 Commons requests per week**, inside the existing weekly rebuild. Caches built before photos existed (no
  `photosAt`) get a photo-only pass at the next check, at most every 6 h until it succeeds; a failed photo pass keeps last
  week's photos and never fails the feed.
- **Licences**: only CC0, public domain, CC BY, CC BY-SA (`extmetadata.License`/`LicenseShortName`, `NonFree` ≠ true).
  Live run: 180 landmarks, 180 with a P18 image, **158 free photos** (CC BY-SA 115 [3.0: 63, 4.0: 40, 3.0 DE: 6, 2.0: 3 …],
  CC BY 21, public domain 17, CC0 5). Skipped 22: 19 Free Art License (FAL), 2 Commons "Attribution", 1 GFDL-only (all
  free, just not on the agreed list; adding FAL would cover e.g. Neue Nationalgalerie, Philharmonie, Bebelplatz).
  Museums: 47 of 49 have a photo. Author HTML is stripped to plain text (drops "No machine-readable author provided …
  assumed", "Photograph by", wiki signatures; "unknown author" if Commons has none: 2 files).
- **Thumbnail width 500 px, not 640**: upload/thumb.wikimedia.org only render the standard thumbnail steps
  (…, 330, 500, 960, …); a 640 px URL answers **HTTP 400** (checked). Thumbnails come from `thumb.wikimedia.org`
  (`utm_*` query stripped). Browsers load only those images, never a Wikimedia API.
- **Rate limits seen**: the Commons/Wikipedia *action API* answered 429 (`x-envoy-ratelimited`, Retry-After 8) for this
  sandbox's shared egress IP for ~6 minutes, then 200; SPARQL and the REST API were fine. The connector's retries cover
  short bursts; a longer block just leaves the photo pass for the next 6-hourly check.
- **Web**: `Selection.photo` (new optional `CardPhoto` in `web/src/core/types.ts`); `web/src/ui/card.ts` renders it through
  the new `web/src/ui/card-photo.ts` + `card-photo.css`: fixed 16:9 frame (max 190 px) on desktop, an 11dvh strip
  (72–104 px, ≈29 % of the 38dvh sheet) on phones, shimmer while loading, `loading=lazy`, `decoding=async`,
  `referrerpolicy=no-referrer`; a failed image removes frame and credit. Museums: their top light is slightly larger (they
  already have their own amber colour); a "Website" row appears where Wikidata has one (100 of 180). Opening hours
  (P3025) skipped: almost never set.
- **Credits**: STATIC_CREDITS line "Landmark photos: Wikimedia Commons …", DATA_LICENSES.md row.
- **Wrangler/Node must be rebuilt/restarted** to serve photos from `/api/feeds/wikidata-landmarks` (the browser test
  served the connector's live output via Playwright `page.route`).

## Far skyline: city-wide buildings below z14 (Dec 2026)
- **Problem**: buildings vanished when zooming out below z13 (OpenFreeMap's `building` layer starts at z13). Worse:
  OpenFreeMap's **z13 building tiles are one merged multipolygon per tile with no attributes**, so between z13 and
  z14 every OSM building rendered as a flat 10 m block (`coalesce(render_height, 10)`); real heights only arrive with
  the z14 tiles.
- **Fix** (`web/src/map/far-buildings.ts`, layer `building-far`, GeoJSON source `far-buildings`): one generalised
  copy of all Berlin buildings, z9.5–14.3, full opacity 10.2–13.9 and cross-fading into `building-3d` over 13.9–14.3.
  `building-3d` now starts at **z14** (opacity 0 → 1 over 14–14.25, full height at once instead of the old 13→13.4
  "grow" ramp). Same colours / lit variants / night windows pattern (the layer comes out of `buildLayers`, so
  applyTimeOfDay and the focus views theme it; `setFarHiddenArea(map, bbox)` hides it where another 3D model, e.g. the
  LoD2 pilot, replaces the OSM buildings).
- **Data**: `npm run build-far-buildings` (tools/build-far-buildings.ts) fetches the z13 (~240) and z14 (~830)
  OpenFreeMap tiles over the Berlin bbox sequentially with a pause (cached in `data/far-buildings-cache/<version>/`),
  takes Planetiler's merged z13 outlines as "blocks", gives each block the area-weighted median height of the z14
  buildings standing in it, keeps buildings clearly taller than their block (towers, spires, Fernsehturm parts) as
  their own extrusion, snaps to a 3 m grid (towers 1 m), drops tiny low footprints and small courtyards. Result:
  ~65k extrusions, ~0.9 M vertices, **1.3 MB gzip** binary (format in shared/far-buildings.ts).
- **Committed asset**: `web/src/assets/far-buildings.bin.gz`, imported with `?url`, so Vite ships it content-hashed
  under `/assets/` (immutable cache), and it works the same in `vite dev`, preview, the Node server and the Worker:
  no staging, no deploy-time build, no new host. Rebuild occasionally (OSM changes slowly) and commit the new file.
  The client fetches it once the map is idle after first load (or at once if the view starts zoomed out), so it
  doesn't compete with the first paint; decode + setData ~0.3 s.
- Attribution: OSM / OpenFreeMap / OpenMapTiles is already on the vector source (MapLibre attribution control).

## BER airport on the map (Dec 2026)
- `web/src/map/airport.ts` (themed via `buildLayers`): runways as 60 m concrete strips (wider when zoomed far out),
  23 m taxiways, concrete aprons, airfield tint; from z12.5 threshold piano keys, touchdown-zone and aiming-point
  marks, edge lines, dashed centreline, designators (06L/24R, 06R/24L) painted on the tarmac; yellow taxi centrelines
  from z14.5; at night green threshold lights, edge lights every 60 m, 900 m approach-light lines with crossbars and a
  sodium glow over the aprons; "BER Airport" label from z8 (OpenMapTiles `aerodrome_label`, iata).
- Markings/lights are laid along the real OSM runway centrelines by `npm run build-airport` (tools/build-airport.ts,
  4 cached z12 tiles) into `web/src/assets/airport-ber.json` (~70 KB, committed, bundled). Terminal/hangar buildings
  come from the OSM building tiles (far skyline below z14, `building-3d` above).

## Divided Berlin: sectors, crossings, surviving Wall pieces (Dec 2026)
- **One connector, bigger payload.** `server/src/feeds/berlin-wall.ts` now also builds `divided` (sectors, old
  boroughs, crossings, deviation check, notes) via `_sectors.ts` and `pieces` (surviving remnants) via
  `_wall-pieces.ts`. No new connector, no registry change. The cache is rebuilt when either field is missing, so
  **the Node server / Worker must be restarted or redeployed** to serve the new payload (~263 KB raw, divided ~97 KB).
  The browser never calls gdi.berlin.de for vector data; the three Wall layers share one poll (`_wall-data.ts`).
- **Sectors (1945–1990).** ALKIS Ortsteile WFS (`gdi.berlin.de/services/wfs/alkis_ortsteile`, dl-de/zero-2.0), 97
  Ortsteile mapped to the 20 boroughs of 1945 (Marzahn/Hohenschönhausen/Hellersdorf split out of Lichtenberg later, so
  23 names), then to sectors: US = Kreuzberg, Neukölln, Tempelhof, Schöneberg, Steglitz, Zehlendorf; UK = Tiergarten,
  Charlottenburg, Wilmersdorf, Spandau; FR = Wedding, Reinickendorf; Soviet = the rest. Dissolved at the connector
  (shared-edge cancellation on 1e-7 quantised vertices), simplified (sectors 8 m, boroughs 20 m). An Ortsteil not in
  the table throws, so a renamed Ortsteil fails loudly instead of silently landing in the wrong sector.
  Areas: US 209.9 km², UK 169.4, FR 104.4, Soviet 404.0.
- **Check vs the Wall.** The West Berlin outline compared with the 1989 border (wall + water border + political
  border): median 5 m, p95 69 m, 95.4 % within 100 m, ~7.5 km more than 100 m off. Nearly all of that is **West
  Staaken** (max 1.76 km): de jure British sector, handed to the Soviet zone in 1951 and back to Spandau in 1990;
  today's Ortsteil boundaries put it in the British sector, so the polygon is the 1945 sector, not the 1951–90 line.
  Also ~200 m at Erlengrund/Fichtewiese (1988 territory swap). Exceptions are described in the cards, not drawn:
  Steinstücken (US exclave, corridor 1972), Lenné triangle (East territory west of the Wall, swapped 1988), smaller
  exclaves. No invented geometry.
- **Crossings.** 11 checkpoints; positions from Wikidata P625 (SPARQL on query.wikidata.org; www.wikidata.org is
  blocked here) and dropped if >1.5 km from the course. Two Wikidata coordinates were wrong (Sonnenallee 813 m inside
  Neukölln, Staaken 1.1 km off at the city limit), so they are overridden by where the road (OSM ways 26236061,
  515037420) crosses the 1989 course; each crossing records `posSource`. Who could cross / opened / closed come from
  the en Wikipedia "Berlin border crossings" article; leads via Wikipedia REST summaries (429s happen: cached, retried
  on the next rebuild).
- **Surviving pieces.** OSM via the maps.mail.ru Overpass mirror (frequent 504s: a failed fetch keeps the previous
  list until the next rebuild). Lifecycle-prefixed tags (`demolished:`, `removed:`, `was:` …), info boards, plaques,
  archaeological sites and water towers excluded; thin closed areas (East Side Gallery) kept as lines; kind
  (original / hinterland / relocated segment / watchtower) by distance to the border wall vs the inner wall; same-kind
  lines within 30 m merged. 54 pieces (595 OSM elements incl. artwork nodes), ~3.0 km still in place; photos from OSM `wikimedia_commons`
  / Wikidata P18 via `_commons.ts` (7 have one). The Geoportal Denkmal WFS (`denkmale:denkmale`) has only ids and
  links, no names or types, so it is not used.
- **Rendering.** Historic course: warm-white translucent body with a glowing rose/magenta top (`#ff5cb2` night,
  `#d61c7e` day; no transit line or road uses it), **height exaggerated** ×8 up to z12.5, easing to the real 3.6 m by
  z17 (legend and card say so).
- **Pieces as 3D Wall elements** (`web/src/layers/feeds/_wall-slab.ts`, SimpleMeshLayer with baked colours like the
  Christmas trees): the L-shaped "Grenzmauer 75" element (3.6 m, 1.2 m wide, L-foot, round cap pipe). Below z15 each
  piece is a row of three elements (towers: a square BT-6-style tower) scaled up to stay ~30–52 px tall, so every piece
  is findable from the city view; from z15 elements stand every 1.2 m along the real OSM line, height exaggerated
  (×8) at z15 easing to real size by z18.5. Painted (graffiti) elements where OSM marks the piece as painted: a
  `tourism=artwork` node with `artwork_type` mural/graffiti/street_art within 15 m (that is how the East Side Gallery's
  pictures are mapped; the wall ways themselves carry no mural tag) or mural/gallery/graffiti in its own tags. Artwork
  nodes count as pieces only when painted on Wall elements (material concrete or "Teile der Berliner Mauer"…), not
  murals that depict the Wall. A faint cool additive uplight at night. Footprint lines (grey, dark rim) fade out at
  z15; labels from z14.5. 54 pieces, 5 painted. Sectors: flat muted fills under buildings, borough edges from z11.5, large labels incl.
  "SECTEUR FRANÇAIS" and "СОВЕТСКИЙ СЕКТОР".
- **Divided Berlin view** (`web/src/ui/divided.ts`): one toggle in the Wall card and as a preset under the Wall layer
  turns on Wall + sectors + pieces + 1953 aerial, dims other deck layers (opacity ×0.2), flies to an overview; off
  restores the previous layers and camera.
- **Wall walk** (preset under "Wall pieces"): pieces sorted by distance (geolocation, else map centre), checkboxes,
  "Nearest 5", nearest-neighbour order, dashed **straight-line** route (said so in the UI), distance at 80 m/min, and
  Google Maps (first 10 stops) / GraphHopper (OSM) walking links. Nearest piece also appears in "Near me".
- Shared files touched (small edits): `web/src/core/types.ts` (card actions, layer presets), `web/src/ui/card.ts`,
  `web/src/ui/dock.ts`, `web/src/ui/hud.ts`, `web/src/ui/nearby.ts`, `server/src/core/api.ts` (STATIC_CREDITS),
  `DATA_LICENSES.md`.
- Testing note: under heavy machine load MapLibre's `load` can take ~55 s in headless Chromium; the controllers only
  start then, so browser checks must wait for `map.loaded()` instead of a fixed delay.
- While the sectors layer is on, Wall memorials within 40 m of a crossing are not drawn (the crossing marker stands for
  them), otherwise a tap on Checkpoint Charlie opened the memorial instead of the crossing card. The memorial list is
  memoised (it was a new array every frame while the pieces layer was on, so deck.gl re-uploaded it each frame).
- Headless clicks on the interleaved overlay sometimes never reach `onClick` under heavy load (the pick itself is
  right); screenshot scripts fall back to calling the overlay's onClick with the same pick. Machine-load crashes of
  headless Chromium were avoided by blocking the far-skyline asset, the transit index and the traffic feed in the
  piece/overview screenshots.

## Landmarks in 3D: detailed models of iconic buildings, city-wide (Dec 2026)

User complaint: Gendarmenmarkt & co. were boxes (OSM footprint extrusions have no domes, spires or pitched roofs).
Layer **"Landmarks in 3D"** (group City, on by default): `web/src/layers/feeds/landmarks3d.ts`. Builder:
`tools/build-landmarks3d.ts` (`npm run build-landmarks3d`, ~1 min with warm cache) + geometry kernel
`tools/landmark-geom.ts`; format `shared/landmarks3d.ts`; tests `tests/landmarks3d.test.ts`.

- **21 landmarks**, drawn from **z10.5** anywhere in the city (the skyline reads from afar): Französischer Dom,
  Deutscher Dom, Konzerthaus, Berliner Dom (+ corner towers), Reichstag (glass dome lit at night), Brandenburger Tor
  (columns + Quadriga), Fernsehturm, Rotes Rathaus, Siegessäule (+ gilded Victoria), Kaiser-Wilhelm-Gedächtniskirche
  (ruin tower + blue glass octagon/bell tower lit at night), Humboldt Forum (dome + lantern), Oberbaumbrücke (towers +
  arches), Marienkirche, Nikolaikirche, St.-Hedwigs-Kathedrale, Neue Synagoge (gilded domes), Schloss
  Charlottenburg (cupola), Funkturm (steel lattice), Bode-Museum (domes), Alte Nationalgalerie, Altes Museum.
- **Sources** (per landmark in `data/landmarks3d/report.json` after a build):
  - OSM `building:part` (Simple 3D Buildings tags) from ONE Overpass query to the maps.mail.ru mirror (cached in
    `data/landmarks3d/cache/overpass.json`, `--refresh` to refetch; retries politely on 429/504). Roofs generated:
    dome/onion/cone/pyramidal/sphere revolved and fitted to the footprint (near-circular footprints → 32-gon);
    gabled/hipped/half-hipped/side_hipped/mansard/gambrel/round/saltbox/crosspitched as piecewise-linear height
    fields on the footprint's minimum-area rectangle (footprint cut along the kink lines, earcut, walls split to meet
    the roof = exact straight skeleton for rectangles); skillion by roof:direction. Colours from building:colour /
    roof:colour / *:material (copper → verdigris, gold → gilded).
  - LoD2 (same ATOM feed as the pilot; 12 km tiles cached in `data/landmarks3d/cache/lod2/`): fills missing part
    heights (sampled from the LoD2 roof surfaces), raises domes OSM maps too low (Bode-Museum), and is the geometry
    itself where OSM's parts are incomplete (Gendarmenmarkt churches, Konzerthaus, Alte Nationalgalerie, Altes Museum,
    Charlottenburg, Humboldt Forum body). LoD2's generalised dome pyramids (steep roof faces above 40 m) are replaced
    by revolved domes fitted to the drum (Französischer Dom 50.1–61.4 m, Deutscher Dom 51.2–63.0 m, Ø 18.5 m).
    OSM maps the Deutscher Dom's pentagonal church body west of the tower as a separate unnamed way (w43347597), so
    its outline also takes the LoD2 footprint `lod2:DEBE01YYK00004Lg` (an outline ref can name a LoD2 gml:id); the
    same for the Französischer Dom's Friedrichstadtkirche (w43346292, `lod2:DEBE01YYK000000j`).
    Each LoD2 building's ground vertices are pulled down to the model's common ground, so porticos on raised
    plinths don't float above the flat map; roofs keep their measured heights.
  - Documented dimensions where neither maps the element: Fernsehturm shaft taper (OSM: plain cylinder; sphere,
    upper shaft and antenna bands are OSM's), Victoria on the Siegessäule (58.6 → 67 m, Wikidata P2048), Quadriga
    block (20 → 26 m, P2048), Berliner Dom lantern crown (82 → 98 m, P2048), Funkturm lattice (OSM maps it as a solid
    pyramid; legs/rings/bracing follow that pyramid, OSM's restaurant and platform parts kept), Oberbaumbrücke's
    seven arches (two arched side walls, no deck: the map's road on the bridge is at ground level and must stay visible).
    **Approximate, not verified:** Charlottenburg's cupola (LoD2 has none; OSM maps only the 13 m drum footprint
    without heights; Wikipedia was rate-limiting this session, so the ≈ 42 m top is a proportion-based estimate).
  - Checks against Wikidata P2048: Fernsehturm 368 ✓, Berliner Dom 98 ✓, Siegessäule 67 ✓, KWG 71 ✓, Reichstag 47
    (model 48), Brandenburger Tor 26 ✓, Nikolaikirche 84.4 (81.8), Marienkirche 91 (90), Funkturm 146.78 ✓.
    Rotes Rathaus: OSM's tower parts reach 94 m, LoD2 83.7 m, Wikidata 74 m (tower); left at OSM's value.
- **Asset**: `web/src/assets/landmarks3d.bin.gz` (**committed**, ~0.37 MB, ~43k triangles), imported with `?url` like
  the far skyline: content-hashed, no deploy-time build, works in dev/preview/Worker. Rebuild + commit when OSM
  changes (rarely). One draw call per landmark (21), same lighting uniforms as the pilot.
- **Hiding what the models replace**: (1) base-map `building-3d`/`building-roof` by OpenFreeMap feature id (ids in
  the asset, ~150; the pilot and the landmarks now share one combined filter via `setOsmHiddenSet` in
  buildings3d.ts); (2) far skyline (`building-far`, z9.5–14.3) by id at runtime: its GeoJSON is read back with
  `getData()` and features whose centre is inside an outline (and which aren't much larger blocks) are filtered out.
  Note: `setFarHiddenArea` in far-buildings.ts uses `within`, which MapLibre only evaluates for Point/LineString
  features: for polygons it is always false, so it hides nothing. (3) The LoD2 pilot: its builder now tags LoD2
  buildings under a landmark outline with material 255 (pilot data rebuilt); the pilot shader drops them while the
  landmarks layer draws, and shows them again when it is switched off.
- **Gotcha**: Overpass `out tags geom` drops relation members (no geometry for multipolygons): use `out geom`.

## Engine migration: core (Dec 2026)

The 3D look moves onto Living Boston's engine (Three.js, hand-written shaders, AO, bloom, AgX, shadows; MIT,
"Copyright (c) 2026 Living Boston contributors"). It runs as a second app at **/3d/** from the same Worker; `/` is unchanged.
See `engine/README.md`.

- **Layout.** `engine/` holds Living Boston's client (`web/`), the `shared/` files it needs, the bake (`tools/bake*`,
  Python) and `cities/berlin`. Its Node server (SSE, better-sqlite3) is not used: it does not fit Workers.
- **Live data without a server stream.** `Live` (engine/web/src/live/store.ts) now takes a `LiveSource`.
  `engine/web/src/berlin/source.ts` polls our Worker (`/api/feeds/<id>`, `/api/weather`, `/api/clouds`) through
  adapters in `engine/web/src/berlin/adapters/` (one file per feed, `defineAdapter` in `adapter.ts`) and emits the
  engine's Delta snapshots, so its layers, cards, status line and clock work unchanged. First adapters:
  `aircraft` (adsb-aircraft → aircraft/helicopter, dead-reckoned between the Worker's 180 s keyless polls) and
  `weather` (Bright Sky observation first, Open-Meteo ICON grid as fallback → env `weather`: cloud layers, precip,
  snow, wind, temperature). `/api/sources` and `/api/near` are answered in the browser (`berlin/api.ts`);
  departures (`/api/predictions`) and playback (`/api/history/*`) are off: live only.
- **Tiles** are static files at `/city/*.gz` (gzip as baked); `berlin/city-files.ts` inflates them in the browser
  because Workers Static Assets serves `.gz` as `application/gzip` and answers a missing file with index.html (treated as 404).
- **Build.** `npm run build` now ends with `npm run build:engine` = `typecheck:engine` → `vite build --config
  engine/web/vite.config.ts` (base `/3d/`, into `dist/3d/`) → `node tools/fetch-city-tiles.mjs` (pinned release from
  `engine/cities/berlin/tiles.json` → `data/city/` → `dist/city/`, plus `_headers` for /city/* and /3d/assets/*).
  A failed download only warns; the classic app still deploys. `SKIP_CITY_TILES=1` skips it. The production build
  command is unchanged. New devDependencies: three, @types/three, @fontsource-variable/instrument-sans, @fontsource/newsreader.
- **Limits.** Bake 0cd3178db1: 9,856 files, 216 MB, largest 2.6 MB. Whole `dist/` with it: 10,433 files
  (Workers Free plan: 20,000; 25 MiB per file). No routing change needed: /3d/* and /city/* are plain assets.
- **Release.** `tools/pack-city-tiles.mjs` packs `data/city` reproducibly into `city-tiles.tar.gz` (212.8 MB) and pins
  tag `city-tiles-0cd3178db1`, sha256 0dc72c8f…5f04. Creating the release from the agent session was refused
  ("Creating, editing, or deleting releases is not permitted for this session type", HTTP 403), so the pinned URL 404s
  until it exists (see Needs human below). The tarball is kept at `data/city-tiles-0cd3178db1.tar.gz`.
- **Weekly bake.** `.github/workflows/bake-city.yml` bakes, packs, creates the prerelease and opens a PR that bumps the
  pin. **workflow_dispatch only** until it has run once successfully; then uncomment its schedule. Needs repository
  setting "Allow GitHub Actions to create and approve pull requests" for the PR step.
- **Tested** with `wrangler dev` (:8795, assets from a scratch dist, /api proxied to production so no extra upstream
  polling) and Playwright/SwiftShader: city loads in ~16–22 s in software, live aircraft at BER and in the air,
  real overcast + snow from Open-Meteo while Bright Sky answered 5xx, no console errors, no failed requests.

**Needs human (engine)**
1. Publish the tiles once (agent sessions can't): `mkdir -p data/release && cp data/city-tiles-0cd3178db1.tar.gz data/release/city-tiles.tar.gz && gh release create city-tiles-0cd3178db1 data/release/city-tiles.tar.gz --prerelease --latest=false --title "City tiles 0cd3178db1 (3D engine bake, 2026-12-14)" --notes "Baked 3D city for /3d/. Not an app release."`
   (the asset file must be named `city-tiles.tar.gz`, sha256 must match the pin; or run the "Bake 3D city tiles" workflow, which creates a new
   version and a pin PR).
2. pages.dev forwards every request through a Pages Function: a /3d/ visit loads hundreds of tiles, each one
   invocation. Prefer the workers.dev URL or a custom domain for /3d/, or build with
   `VITE_CITY_BASE=https://<worker host>/city/` (tiles send `Access-Control-Allow-Origin: *`).

**Open:** radar drape (`/api/img` relay), departures, transit/bikes/rivers adapters, history playback, the fallback
film (`/media/preview.mp4` does not exist for Berlin), and the bake has no GTFS lines (`bake.json` "gtfs": []).

## Engine migration: classic feeds (Dec 2026)

Ported to the engine as adapters in `engine/web/src/berlin/adapters/` (helpers in `engine/web/src/berlin/feeds/`),
each with its licence in the "Data sources" drawer:

- **Bike share** (`bikeshare.ts`): nextbike stations (`/api/bikes`), Call a Bike stations (`/api/feeds/callabike`) →
  `bikeshare` (ring = bikes / capacity, card: bikes, open docks, Empty/Full/Open). Free-floating nextbike/Call a Bike
  bikes and Dott e-scooters (`/api/feeds/dott-scooters`) are grouped into 250 m cells (`feeds/cluster.ts`): GBFS ids
  rotate per rental and ~8,000 single marks would crowd the map. Scooter cards say "E-scooters" and average battery
  (`ui/app.ts`: the bikeshare card now reads optional `props.kick` / `props.unit`). Dott zones: not ported.
- **Rivers** (`rivers.ts`): 20 PEGELONLINE gauges → `gauge` with readings (level, vs mean, usual range, state, trend,
  surface NHN, lock step, water temperature). The engine's water level (`tide` → `U.uTide`) is **not** driven: it moves
  the 260 km sea plane and the reflection mirror; Berlin has no sea or tidal water in the bake and its rivers sit at
  ~29–35 m NHN, so any level would flood low ground. Real values are on the cards.
- **Rain radar** (`radar.ts`, `feeds/radar.ts`, `feeds/radar-loop.ts`): the RADOLAN grid is resampled in the browser
  into north-up PNG data URLs over the grid's lon/lat box (inverse of the corner mapping, classic colour ramp) → env
  `radar` `{url, bounds, frames}`. `main.ts` loads data:/blob: URLs directly (others still via `/api/img`) and loops
  the last hour (`radarLoop`). Older than 25 min (Bright Sky 5xx) → `url: null`, drape off. Bright Sky answered 502
  all session, so the drape was not seen live; resampling is unit-tested (`tests/engine-feeds.test.ts`).
- **Warnings** (`warnings.ts`): DWD via Bright Sky → `weather-alert` events (city-wide, districts in the card),
  kept until their own expiry while Bright Sky is down.
- **Air quality** (`air.ts`): BLUME/UBA stations → `sensor` (layer "Weather & environment sensors", off by default),
  plus an `air-quality` event when a station's EAQI band is Poor or worse.
- **Satellites** (`space.ts`, `feeds/orbits.ts`): ISS and Tiangong passes over Berlin in the next 24 h → `satellite-pass`
  events (SGP4 via satellite.js); visible passes are listed in "what's happening". The 150 "visual" satellites are not.
- **Roadworks/closures** (`roadworks.ts`): VIZ → `road-closure` / `traffic` (hazards) / `construction` events with the
  street drawn as `path`.
- **VIZ traffic** (`traffic.ts`): network (`viz-traffic-net`, fetched every 3 h) + live LOS (`viz-traffic`, 90 s) →
  `roadsegment` lines for category I–II roads (~9,000), coloured by level of service; their mean also feeds the
  ambient car density. Plus a `traffic` event per road with a jam (in "what's happening" only with 3+ jammed sections).
- **Skipped: power mix** (Energy-Charts): a Germany-wide aggregate with no place in the city and no engine slot
  (no env reading or panel uses it); an event for it would be noise.
- `city.json` `text.layers`: "buoys" → "River & canal levels", "bikes" → "Bike & scooter sharing".

## Engine migration: live public transport (Dec 2026)

Transit in the 3D engine (/3d/) reuses the classic app's transit Web Worker unchanged
(`web/src/transit/engine.worker.ts` through `web/src/transit/client.ts`): same GTFS index, same GTFS-RT delays,
same BVG radar matching, so the vehicle count equals the classic layer's by construction.

- **Files.** `engine/web/src/berlin/transit/feed.ts` (asks the worker for a snapshot every 5 s, builds entities,
  stations, departures, next stop of the selected vehicle) and `engine/web/src/berlin/adapters/transit.ts` (hands
  them to the Live store: the full set on each 30 s poll, each new snapshot from `tick()`; it polls
  `/api/feeds/bvg-radar` only for its health). Small edits: `main.ts` (`transit.bind(fleet, height)`), `berlin/api.ts`
  (`predictions` → the worker's departures for stopId `vbb:<station>`), `ui/app.ts` (card kick from `props.modeName`,
  a Delay row, station kick from `props.kick`), `cities/berlin/city.json` (layer names), `web/vite.config.ts`
  (dev proxy for `/data/*`, where the transit index lives).
- **Kinds.** U-Bahn and S-Bahn → `subway` (EMU model, cars from the real train length), tram → `lightrail`,
  regional trains → `commuter`, bus (incl. SEV) → `bus`, ferry → `ferry`. Colours: `lineColor()` (official BVG /
  S-Bahn colours). Basis: live BVG fix → observed, timetable + GTFS-RT delay → estimated, timetable only → scheduled.
- **Smoothness / route ids.** The Fleet glides along a Path when `props.route` names one in `fleet.rail` / `fleet.bus`.
  Instead of mapping to shapes.json route ids (VBB has several route_ids per line, buses are keyed by name there),
  every vehicle gets its own Path, registered under `vbb:<tripKey>` and removed when the trip ends: the stretch of GTFS
  track the worker already sends for it (train tail at t0 → head at t0 + 6 s), at ground height + 0.4 m for trains
  (the Fleet draws consists at the path's y). So vehicles follow the real shapes with or without a baked shapes.json;
  shapes.json only adds the route ribbons. Three rules keep motion continuous:
  (1) the entity position is the t0 + 6 s point and its `t` is stamped when handed to the Live store, so the Fleet's
  glide (≈ 1.08 × the spacing of `t`) lasts until the next fix arrives, worker delays and the 1 s adapter tick included;
  (2) never backwards: when a newer delay or live fix puts the head behind the last target (< 400 m), the vehicle
  waits at its last target on its last track until the estimate passes it;
  (3) forward corrections (live fixes moving a train on by hundreds of metres) keep the old track from where the
  vehicle is drawn, joined to the new one, so it glides there instead of snapping to the new track's tail.
  Measured (Fleet driven at 20 Hz, 60 s, ~150 vehicles within 3 km of Alexanderplatz, SwiftShader on a loaded
  machine): largest single step 14.7 m in 50 ms (before these rules: up to 400 m); no vehicle recreated. Short pauses
  remain when the worker is late on this loaded box (snapshots 8–9 s apart instead of 5).
- **Stations.** Rail, tram and ferry stations (≈1,040 groups; bus-only stops left out) as `station` entities with
  their lines and colours (from the worker's line views); the card shows the live departures board.
- **Open.** U-Bahn runs on the surface (no tunnel flag in the GTFS index; the bake's shapes have none either);
  headsign and next stop are fetched only for the selected vehicle (hover titles and search show no direction);
  station cards show the time the station list was built as their age.

## Engine migration: city content (Dec 2026)

Christmas markets, landmarks, museums, the Berlin Wall, Divided Berlin, food & drink and the tours now run in the
3D engine (`/3d/`). Everything reads the existing Worker feeds; nothing new upstream.

- **Adapters** (`engine/web/src/berlin/adapters/`): `markets.ts` (city-markets), `landmarks.ts` (two adapters,
  landmarks and museums, from wikidata-landmarks), `landmarks-tours.ts` (wikipedia-tours, texts only),
  `wall.ts` (berlin-wall → `wall`, `wallpieces`, `divided`), `food.ts` (osm-food). Each has a Data sources record
  with its licence (berlin.de CC BY, OSM ODbL, Wikidata CC0, Wikipedia CC BY-SA 4.0, Commons per file, Geoportal
  dl-de/zero-2.0).
- **3D** (`engine/web/src/berlin/city/`): `markets3d.ts` builds tiered trees with a star and twinkling fairy lights
  (HDR, so they bloom at night). They are oversized and grow when zoomed out, glow only while open (from the
  preview light time), and weekly markets get copper beacons. `wall3d.ts` draws the 1989 course as an exaggerated
  glowing curtain and line, and the surviving pieces as painted slabs or watchtowers. Pieces are big far out and
  real-sized up close. `sectors3d.ts` drapes the four sectors on the ground. `index.ts` (`BerlinCity`) wires these
  in, plus labels, picking and the Divided Berlin view (Wall on, 1953 aerial on, overview flight).
- **1953 aerial photos**: a past map (`aerial-1953`) loaded straight from the gdi.berlin.de WMS, which sends CORS
  `*`. `live/pastmaps.ts` gained `PastMap.url` with `{z}/{x}/{y}` or `{bbox-epsg-3857}` templates.
- **Wikipedia cards**: landmark, museum, piece and crossing entities carry `props.wiki` (text, Commons picture,
  author and licence). `ui/app.ts` renders the engine's own Wikipedia card from that instead of the `/city/wiki`
  relay our Worker lacks.
- **Tours**: `city/tours.ts` turns `shared/tours.ts` plus the tour-wiki texts into the engine's `Tour[]`, with
  4 walks plus "Viewpoints over Berlin". Stop pictures are Commons URLs.
- **Layer defaults**: markets, landmarks, museums, wall and wall pieces are on. Food (16k places, shown from close
  zoom only, about 13% slower frames on swiftshader) and Divided Berlin are off.
- **Shared engine edits** (minimal): `live/layers.ts` (7 layers, group "History"), `ui/labels.ts` (`add(key,
  list)`), `live/pastmaps.ts`, `live/tours.ts` (https stop pictures), `ui/app.ts` (`p.kick`, `props.wiki`),
  `main.ts` (one `new BerlinCity(...)`).
- **Testing**: port 8798 was already taken by another workerd, so my wrangler ran on 8806. Overpass gave 504s
  there (no memorials, food or weekly markets), so the browser tests ran through vite on 5253, proxying the
  shared :8790 Worker and serving saved real 8806 payloads for berlin-wall (pieces/divided), wikidata-landmarks
  (photos) and wikipedia-tours. Screenshots used default quality: `setQuality('high')` crashed Chromium (out of
  memory while a bake was running).
- **Open**:
  - The market card's "Now" row follows real time while the 3D open state follows the light preview.
  - The East Side Gallery comes through as "Hinterland wall, Friedrichshain" (an OSM naming issue in the server's
    pieces).
  - Far-out Wall towers read as grey plates at the 30 km view.
  - Viewpoint stops have no "next stop" line.

## Performance pass (Dec 2026)
User report: "laggy, the smoothness is gone". Measured first, in headless Chromium with SwiftShader (CPU GL), 1440×900,
DPR 1, all default layers. Absolute fps there is meaningless, so the harness counts what the GPU gets (draw calls,
triangles per MapLibre style layer / deck layer, via wrapped WebGL), JS time per frame, long tasks and a CPU profile.
Scripts (not committed): instrument.js / hooks.js / run.cjs in the session scratchpad.

| view | before: tris / draws | after: tris / draws |
|---|---|---|
| z11 city, pitch 45 (static) | 5.14 M / 883 | **2.26 M / 834** (−56 %) |
| z15.5 Mitte, pitch 60 (static) | 5.91 M / 704 | **2.83 M / 675** (−52 %)¹ |
| z15.5 Mitte, pointer moving | 7.24 M / 740; `readPixels` ~4 s CPU per s | **3.20 M / 703**¹; `readPixels` ~1.3 s per s |

¹ without the new landmarks3d layer (44k tris / 21 draws before): the harness hooks crash the renderer with it on.
z13 could not be measured (renderer killed with the harness on, before and after; the app alone peaks at ~0.9 GB there).

What changed (biggest first):
- **Transit cars**: low-poly cab/mid meshes below z15 (96/48 tris vs ~408/~360) and the x-ray ghost always low-poly;
  cars of vehicles outside the view (+15 %) are neither built nor drawn. Vehicles + ghosts at z15.5: ~2.1 M → ~0.2 M tris.
- **Far skyline** (`building-far`): zoomed out it only draws footprints that can show: ≥ 4,000 m² below z11,
  ≥ 2,000 m² z11–12, ≥ 600 m² z12–13, everything from z13; anything ≥ 25 m tall always. Footprint area is a new
  `area` property from `farToGeoJSON`. z11: 2.36 M → 1.07 M tris. `setFarHiddenArea` composes with this filter.
- **building-ao** line-join miter instead of round: 1.06 M → 0.30 M tris at z15.5, no visible difference.
- **Hover picking** (map/hover.ts): deck picked on every pointer move (a synchronous GPU readback each frame); now
  at most one hover pick per 90 ms and none while the map is moving. Clicks unchanged.
- **Adaptive resolution** (map/quality.ts, after Living Boston's device tiers): start DPR capped at 2 and at a ~4.2 M
  pixel budget; while frames take > 24 ms for 3 s, step down (2 → 1.75 → 1.5 → 1.25 → 1), back up after 20 s fast.
  `?dpr=1.5` pins it. Debug: `window.__lbQuality`.
- **Trees**: green all year (opaque summer crowns, shade varied per species/tree, conifers darker, night dimming to
  ~0.64–0.68 instead of near-black; the see-through winter twigs used blending and drew more). Trunks only for the 4
  nearest tiles, full meshes only near and ≥ z15.6, a 10-triangle crown for far tiles; picking only near.
  Trees at z15.5: 563k / 19 draws → 444k / 13 (crowns + trunks).
- **Traffic** off by default (its glow was 380–700k tris at z15.5, and it re-tessellated the hot list every frame:
  fixed with a cached array). **Clouds** re-placed at most 10×/s while the camera moves. **Radar** frame rendering
  in 8 ms slices (was 30 ms, a visible hitch).
- **Layer toggles are remembered** (localStorage `lb-layers-v1`, only explicit switch clicks), so someone who turns
  traffic back on keeps it.

Still open: landmarks3d re-reads the whole far-skyline GeoJSON on every `sourcedata` and draws 21 layers (one per
landmark); building-roof at night (390k tris); the satellites layer's 300 ms propagation spikes.

## Engine is the root (Dec 2026)

The Three.js engine is now the main site; the classic MapLibre app moved to /classic/.
- **Layout of dist/**: engine at `/` (vite base `/`, outDir `dist/`, built first because it empties dist/), classic at
  `/classic/` (base `/classic/`, outDir `dist/classic/`), transit index etc. at `/data/*`, baked city at `/city/*`,
  `/api/*` from the Hub. Both apps use root-absolute `/api/` and `/data/` URLs, so nothing else changed for them.
  `dist/_headers` now comes from `engine/web/static/_headers` (was `web/public/_headers`, which would land in
  dist/classic/); `tools/fetch-city-tiles.mjs` appends the `/city/*` rule (cache a day, CORS `*`).
- **Routing** (`cf/worker.ts`, `run_worker_first` in wrangler.jsonc): `/3d` and `/3d/*` 301 to `/` (query kept, the
  `#camera` hash survives), `/classic` 301 to `/classic/`. Everything else is Workers Static Assets as before.
  The Node server (`server/src/main.ts`) serves a folder's index.html, so /classic/ works there too.
- **Tiles in the repo**: the bake (0a6d18ac1f, 9,856 files, ~259 MB, largest file 2.6 MB) is tracked in
  `engine/cities/berlin/city/`. `fetch-city-tiles.mjs` looks in `CITY_TILES_DIR`, then that folder, then `data/city/`,
  then the pinned release. The engine dev server reads the same folders. "Needs human (engine) 1" (publish the
  release) is no longer needed for deploys. To ship a new bake, replace the folder and bump `tiles.json`.
- **Request budget**: `engine/web/.env.production` sets `VITE_CITY_BASE=https://living-berlin.servetbbayraktar.workers.dev/city/`,
  so a visit on living-berlin.pages.dev loads its ~100+ tiles from the Worker's workers.dev host (static assets, no
  Pages Function invocation) instead of through the pages.dev forwarder (every request is a Function invocation,
  100k/day). Plain GETs with no custom headers, so no preflight; `/city/*` sends `Access-Control-Allow-Origin: *`.
  A page on localhost/127.0.0.1 ignores the base and uses its own `/city/`. Set `VITE_CITY_BASE=/city/` in the build
  environment to turn it off (e.g. once a custom domain points at the Worker). The workers.dev subdomain must stay enabled.
- **Classic map link**: About → Sources ends with "Prefer a flat map with every layer? Open the Classic map"
  (`text.credits` in engine/cities/berlin/city.json; engine/web/src/ui/app.ts was not touched).
- **Scripts**: `npm run build` = typecheck → typecheck:engine → engine build → classic build → stage-data →
  fetch-city-tiles. `build:engine` (engine only; it empties dist/, so run `build:classic` after it) and the new
  `build:classic`. Classic dev server now at http://localhost:5173/classic/, engine dev at http://localhost:5174/.
- **Build command** in Cloudflare is unchanged: `npm run build-gtfs && npm run build-trees && npm run build`.
- **Limits**: full dist/ = 10,437 files (Workers limit 20,000 on Free, 100,000 on Paid), largest 4.1 MiB
  (`data/transit-index.json.gz`; limit 25 MiB).
- **Tested** with `wrangler dev` + headless Chromium (SwiftShader, `sessionStorage lb.force=1` to skip the
  no-GPU film): / boots the city in ~20 s, "1,572 moving · 22 sources live", no console errors; /classic/ shows 1,547
  vehicles, bikes, radar, no failed requests; /3d/?foo=1#… lands on /?foo=1#…; with the page on a non-local host and
  tiles served cross-origin from the workers.dev URL (routed to the local Worker with its real headers), 99 tile
  requests went there, all with ACAO `*`, and the city loaded. tsc, typecheck:engine and vitest (193 tests) pass.
- **Still mentions /3d/**: `.github/workflows/bake-city.yml` (release notes text, and it still creates a release +
  pin PR rather than updating engine/cities/berlin/city/); left to the session that owns .github/.

## TODO (user feedback 2026-12-14, for the next session)

Done now: bikes/scooters and the e-scooter no-parking zones are off by default (old saved "on" is cleared once); the selected vehicle no longer gets the animated ring, only a slightly stronger glow.

Progress (later the same day): DONE, pushed and not yet seen by the user:
- crisp vehicle markers (#1, first step)
- U-Bahn filter verified live (#2)
- lighter fog (#3)
- station cards no longer append Nearby (#4; the bug itself did not reproduce headlessly, so ask the user to recheck)
- network view with a "Dim city" toggle (#5)
- thinner bar (#6)
Still open: quality comparison (#3), baselines (#8). Now done: EV charging (#7), from an OSM snapshot of ~1,975 stations (layer "EV charging", on, close up; no live occupancy). Trains on bogies with bellows and bending Metro/Express buses (#1).

Still to do, in order:
1. **Vehicle markers look poor.** The halo dots (`halos()` in `engine/web/src/berlin/transit/map.ts`, plus the `dots` Points in `engine/web/src/live/fleet.ts`) read as low-quality blurry circles. Wanted: vehicles drawn as small trains/wagons (articulated cars along the track, line colour, heading-aligned), like classic's vehicles, which were big when zoomed out and shrank to true size when zoomed in. Classic did this in `web/src/layers/transit.ts` (size by zoom). Replace the soft halo with crisp shapes at mid/far zoom and real wagon models close up; keep the line-colour glow subtle.
2. **Focus views (second bar):** after picking U-Bahn or S-Bahn, check the other modes really drop out and the chosen mode's vehicles stand out (user saw everything still showing). Verify on the live site, with `window.lb.transitMap.getFocus()`.
3. **Look regressed vs the earlier engine build:** the user felt quality was better before the HUD/layout change (faster now, but softer). Compare quality tier, DPR and fog settings (`engine/web/src/engine/device.ts`, `env.ts`); there is also more fog than wanted, so reduce the default fog density.
4. **Bug: station card disappears.** Clicking a station shows its U-/S-Bahn details for about a second, then the card switches to the "nearby" list below and the details are gone. Likely something re-selects or clears the selection right after the click: the station-label tap in `transit/map.ts`, the hover/pick in the engine, or the HUD card re-rendering from `app.sel`. The details must stay until the user closes them.
5. **"Network activity" view per mode (second bar).** Picking U-Bahn, S-Bahn, Tram, Bus, Regional or Ferry from the second bar (not the left layer panel) should offer a clean, almost black-and-white view:
   - the city, the map and street names greyed or desaturated and dimmed
   - only that mode's network in colour: its lines, stations and the vehicles running now, with delays visible
   Keep the current (lighter) focus view as an option, with a toggle such as "Network view" or a second tap on the button. Build on the full-screen veil and `setFocus` in `transit/focus.ts` and `transit/map.ts`, making the veil stronger and fully desaturated, and hide the other markers in this mode.
6. **Thinner transport bar.** Make the second bar (U-Bahn, S-Bahn … with search, `engine/web/src/berlin/hud/modes.ts` and its CSS) a little thinner: less padding and height, smaller icons and labels. Keep tap targets usable on phones.
7. **EV charging (new layer, then gas stations).** There is no charging data in the app yet; the `ev` entry in `hud/stats.ts` is only a placeholder group. Candidates:
   - Locations: OSM `amenity=charging_station` via Overpass (already used for food), or the Bundesnetzagentur Ladesäulenregister (official, static, CC BY 4.0), or Berlin's own charging-point data on gdi.berlin.de / daten.berlin.de.
   - Live free/occupied status: not generally open data. Check the Berlin operators' data on daten.berlin.de and the national open data portal (MobiData BW also publishes OCPI-style charging data) before promising live status.
   - Gas stations with live prices: Tankerkönig API (MTS-K data, free key; ask the human for the key and add `creativecommons.tankerkoenig.de` to the allowlist).
   - Placement: a layer in the "Streets" group of the left panel (off by default). Optionally add an "EV" chip at the end of the second bar that opens a charging-focused view.
8. Commit visual baselines (`npm run test:visual:update`) once the look is settled.

## Time travel: historic aerial photographs (Dec 2026)
- Geoportal Berlin WMS (dl-de/zero-2.0, CORS `*`, gdi.berlin.de already allowed): `luftbild_1928_04`, `luftbild_1938_04`,
  `luftbild_1953_22`, layer `c_luftbilder_<y>_raster`. 1959, 1964, 1984, 1989 (1:4 000 and 1:10 000), 1990 (East, 1:12 000)
  and 1994 services exist but only publish photo centres and coverage, no mosaic. truedop_2023/2024 are today's.
- 1928 and 1938 only draw in **EPSG:25833** (CRS:84 and EPSG:3857 return blank). `live/pastmaps.ts` got a `grid: 'utm33'`
  mode: 256 px tiles on UTM squares (128 m … 8 km), each draped through `live/utm.ts` (Krüger series, tests/utm33.test.ts).
  1953 stays on web-mercator tiles. 1938 covers parts of the outer city only (none in Mitte): transparent PNG.
- UI: the Time drawer (T, the moon button) has a "Time travel" chip row (Today · 1928 · 1938 · 1953) instead of the old
  dropdown, and "Hide today's buildings" (default on, `lb.pastHide`): sets the buildings' year uniform to -1, which hides
  every building through the existing build-year test (shadows too). Landmark models and trees stay.
- Tiles come straight from gdi.berlin.de (as the 1953 photos already did), like base map tiles; not through our server.
- Ideas: a year slider with real building ages (Umweltatlas "Gebäudealter" WFS, to bake into /city/years/), 1990/1994 if
  the Geoportal ever publishes their mosaics, a swipe/compare view.

## Station cards, "source not responding", Wall photos (Dec 2026)
- **Station card blinking (fixed).** `App.refreshPanel` rebuilt the card every 0.9 s and kept the old DOM when the text was
  unchanged, but building the new body had already *moved* the shared departure board (one live element per station)
  into the discarded copy: the list vanished until the text next changed. The board is now marked `data-keep`, and a
  body holding one is always put back.
- **"Source not responding" on live data (fixed).** The Hub answers `updated: null` (no data, no error) for a few
  seconds after it restarts (deploys, evictions); the browser took one such answer as a dead source. Now a source stays
  "ok" while its last good data is inside its staleness window and no feed reported an error (`berlin/source.ts`).
  The Hub also saves `bvg-radar` every 2 min (`PERSIST_FAST` in `cf/hub.ts`), so after a restart it serves the last
  positions at once and keeps its schedule instead of refetching.
- **Request volume.** Polling is already server-side and per-feed (transit 30 s, planes 180 s without a key, most
  others minutes to hours); a hidden tab polls nothing. Seen failing on 15 Dec: adsb.lol 429 "quota exceeded"
  (keyless quota is per IP, and Workers share egress IPs; a free key, `ADSB_LOL_API_KEY`, would fix it), and
  luftdaten.berlin.de 403 to the Worker (air quality falls back to its last data).
- **Wall piece photos.** Pieces without an OSM/Wikidata photo get a geotagged Commons photo of the Wall taken within
  25–100 m (`nearbyFiles` in `_commons.ts`, names matching Mauer/Wall/East Side Gallery, towers prefer Turm/Tower).
  `topUpPhotos` runs between weekly rebuilds, ≤ 15 lookups per run (a Worker run has an outgoing-request cap), retries a
  piece after 30 days; rebuilds keep files found earlier. Tested on the live list: 7 → 24 of 43 pieces with a photo.

## Cinema mode (showreel)

- **What:** a narrated, hands-free tour of what Living Berlin shows, for watching or screen recording. Start it from More → "Cinema mode" or with the **K** key. **Esc** (or the Stop button, which shows only while the mouse moves) ends it. **← / →** step between scenes. Touching the map also ends it.
- **Scenes** (`engine/web/src/berlin/extras/showreel.ts`, `SCENES`), about 4 minutes in all:
  - the city overview and Alexanderplatz
  - the U-Bahn, S-Bahn, tram and bus networks (network view)
  - riding along with a live train or tram
  - Brandenburger Tor
  - Museum Island, then time travel 1928 → 1953 → today
  - Potsdamer Platz with the Wall line, then Divided Berlin
  - East Side Gallery and Oberbaumbrücke
  - a Christmas market (live, from the markets feed)
  - Tempelhofer Feld
  - a live plane at its real height
  - clouds and rain radar
  - Mitte at night (skipped when it is already dark)
  - the closing credits
- **How it behaves:**
  - Scenes that need something live (a train, a plane, a market) look for it when they start and are skipped if there is none.
  - The interface is hidden. Station and street labels stay.
  - Each scene's layers, network view, historic map and light hour are worked out from the start of the film, so a jump lands in the same state as playing through.
  - On exit, the visitor's own layers, focus, map and light come back.
- **Captions:** `#xx-cinema` in `extras.css`. A 3 px progress line runs along the bottom.
- **Tests:** `tests/showreel.test.ts` checks the scene data. The player was checked headless: captions, the follow of a live tram, time travel, and the restore on Esc.

## Loading skyline and glowing EV chargers

- **Loading screen:** the classic app's hand-drawn Berlin skyline (Reichstag, Brandenburger Tor, Dom, Fernsehturm, Rotes Rathaus, Oberbaumbrücke) is back on the engine's loading screen.
  - It lives in `engine/cities/berlin/boot.svg`, which the engine's Vite plugin inlines as `%CITY_BOOT%`.
  - The gold `.ink` path draws itself as loading progresses.
- **EV charging:**
  - `berlin/extras/ev3d.ts` draws every station (about 2,000) as a glowing green bolt that breathes slowly. Fast chargers (50 kW and up) are bigger. The bolts are brighter at night and stay visible out to the whole city (up to about 40 m a pixel).
  - The clickable glyphs now show from 6 m a pixel instead of 2.6, in a brighter green.

### Cinema mode, round 2

- **One look per scene:** each scene now switches on only the layers it is about. The Wall shows only at Brandenburger Tor, Potsdamer Platz, Divided Berlin and East Side Gallery; markets, EV and radar/clouds each show only in their own scene. The exploring icons stay off throughout.
- **Clear air:** while the film plays, `AIR.clear` in `engine/sky.ts` drops the weather's haze and fog. The Weather scene lets the real weather show.
- **Network scenes:**
  - The other modes' vehicles are hidden instead of greyed (film only; the normal network view is unchanged).
  - Vehicle markers stay full strength and are 45% bigger in any network view, so a train stands out on its own glowing line.
  - Every vehicle marker has a slow pulse.
- **Tours as films:** the tour bar's Back and Next restart the film from that stop (`Extras.film(tourId, from)`). Before, the film's own timeline kept the camera where it was.
- **Planes when adsb.lol is over quota:** the Worker serves its last snapshot. The browser now keeps dead-reckoning each plane on its last track, speed and climb for up to 15 minutes (was about 7), marked "estimated", and drops planes that fly more than 75 km out.

## Fewer upstream requests (nextbike, PEGELONLINE) and a full source list in the README

- nextbike: the Worker polled every 60 s and read the GBFS discovery file every time (4 requests a minute). Now every
  5 min, with the discovery file cached for a day (re-read if a feed request fails): about 0.6 requests a minute.
  The browser asks our Worker every 150 s instead of 60 s.
- PEGELONLINE: each 15-min poll made one station-list request plus one 6-h history request per Berlin gauge (~21).
  Connectors now get their last good data (`fetch(prev)`, restored from Durable Object storage after a restart), and
  the river feed grows the 6-h history from the station list's current readings. A gauge's history is only
  downloaded when the kept one is too short or has a gap of over an hour (first start, a long sleep). Normal polls:
  one request per 15 min.
- README: the source table listed 3 sources. It now lists every live feed with its host and polling interval, and
  every baked dataset; DATA_LICENSES.md stays the licence reference.

## Performance pass, round 1 (engine)

Measured headless (SwiftShader, Medium tier, 1100×650, Mitte at 3 km, 15:30 light), triangles per frame:

| | before | after |
|---|---|---|
| Shadow pass | 4.04 M | 2.18 M |
| Main pass | 4.10 M | 3.71 M |

- Tree shadows were the largest single cost (2.27 M triangles, more than the visible trees). The shadow pass now draws
  the 20-triangle crown instead of the 330-triangle one whenever a shadow texel is coarser than 35 cm (0.41 M).
- Far 4 km building tiles drew every vertex even where near 1 km tiles covered them (only the pixels were masked).
  Their triangles are now sorted by 1 km cell at load and drawn as runs of unmasked cells (`byCell`/`farRuns` in
  tiles.ts), in the main, shadow and reflection passes.
- The shadow map is redrawn at most every other frame while the view moves (it covers well beyond the screen).
- `en.mpp` and ~15 per-frame callers read `canvas.clientWidth/Height`, forcing a layout after every DOM write.
  The size is now kept by `resize()` (`en.cssW/cssH`).
- The Christmas-market trees were rebuilt (new buffers, upload) on about half the frames as a drifting camera nudged
  their scale; a 6 % hysteresis makes it 2 rebuilds in 30 frames (markets.update 1.8 → 0.3 ms).
- Medium tier: MSAA 4× → 2× (half the multisample bandwidth on the HDR target; High keeps 4×).

Screenshots before/after at the same pose are identical apart from live labels. There is no GPU here, so the fps
effect on real hardware is not measured; the honest expectation is "noticeably smoother on integrated GPUs", not 100×.

## Cloudflare Web Analytics

The Pages project had Web Analytics switched on (site tag f5315df7…), but nothing was recorded: the one-click
injection does not reach HTML served through Pages Functions. The beacon is now in the `<head>` of both pages
(engine/web/index.html and web/index.html for /classic/). Aggregate only: page views, visits, referrers, countries,
devices, Core Web Vitals; no cookies, no per-person data. The token is public by design.
