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

**Hosting.** Fly.io is not required. A Cloudflare port (Pages + Worker/Durable Object cache, GTFS build in GitHub
Actions → R2, positions computed in the browser) is feasible; waiting for the user's decision.

## Status (2026-12-13, session 1)

Phase 0 and Phase 1 are built and tested against the live feeds. **The app is not deployed yet:** this
session had no `FLY_API_TOKEN` (see "Needs human"). Everything else for the MVP check is done.

- Public URL: _not deployed yet_. Planned app name `living-berlin` → https://living-berlin.fly.dev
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

1. **Fly.io deploy (one time).** This session had no Fly token, so nothing is deployed yet. Deploys are wired up
   through GitHub Actions (`.github/workflows/ci.yml`): every push to `main` builds, tests, then runs
   `flyctl deploy --remote-only`. To switch it on:
   ```
   fly apps create living-berlin                 # or another name; then update `app` in fly.toml
   fly tokens create deploy -a living-berlin     # copy the token
   ```
   Add the token as the repository secret `FLY_API_TOKEN` (GitHub → Settings → Secrets and variables → Actions), then
   merge this branch to `main`. Alternatively run `fly deploy` once from a checkout. The app will be at
   https://living-berlin.fly.dev. With CI doing the deploys, agent sessions don't need the Fly token at all.
   No volume is needed: the GTFS index (4 MB) is rebuilt on boot (~40 s, transit shows "building" meanwhile) and weekly.
   1 GB RAM + 512 MB swap (in `fly.toml`) covers the server (~200–350 MB) plus the rebuild child (~500 MB).

2. **Optional keys** (not needed to run): `ADSB_LOL_API_KEY` (faster plane polling), a Ticketmaster key (events
   layer), DB FaSta key (station lift/escalator status). Store as secrets, never in the repo.
3. **Hosting decision:** stay on Fly.io (needs `FLY_API_TOKEN`) or port to Cloudflare (needs a Cloudflare API token).

## Next

- Deploy, record the URL, run the MVP check (load time < 5 s, three live layers), tick it off.
- Then Phase 2, starting with planes (adsb.lol).
- Ideas noted while building: show tunnels (U-Bahn is drawn at street level), use VBB line colours for U/S lines,
  draw route shapes on hover, persist the index on a volume to skip the boot rebuild.
