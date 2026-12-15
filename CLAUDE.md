# Living Berlin — Project Spec & Build Loop

A live 3D map of Berlin, modeled on **Living DC** (https://github.com/asbadatala/living-dc, live at living-dc.fly.dev), which itself was inspired by Philip Anderson's *Living Boston*. Vehicles, weather, bikes, river levels and trees are driven by free, open data feeds.

This file is the source of truth for every agent session working on this repo. Read it fully at the start of each run.

---

## 1. Goal

**MVP:** a publicly reachable web app showing Berlin in 3D with at least these live layers:

1. Public transport vehicles (U-Bahn, S-Bahn, tram, bus) moving on the map, with positions estimated from timetable + live delays
2. Rain radar overlay (animated)
3. Bike-share stations/bikes with availability

**Full vision (after MVP):** planes, river level, trees, official 3D buildings, traffic, clouds, boats. See the Roadmap (section 7).

**Definition of done for the MVP:** the app is deployed, reachable at a public URL, loads in under ~5 seconds on desktop, and all three MVP layers show live data (verified against the real feeds, not mocks).

---

## 2. Working rules for the agent

- **Start by studying `living-dc`.** Clone it, read its structure, and reuse its stack and connector pattern wherever possible. Forking its approach beats reinventing it. If something in this file conflicts with what works in living-dc, prefer living-dc's proven approach and note the deviation in `NOTES.md`.
- **One roadmap item per run.** Pick the first unchecked item in section 7, implement it, test it against the live feed, tick it off, and open a PR. Don't start a second item in the same run.
- **Always test against live data.** If a feed host is blocked (HTTP 403 with `x-deny-reason: host_not_allowed`, or `ENOTFOUND`), stop and write the missing domain into `NOTES.md` under "Blocked hosts". Do not fake the data or silently switch to mocks.
- **Never commit secrets.** API keys and deploy tokens come from environment secrets only.
- **Keep `main` deployable.** Each PR must build and pass its checks before merging.
- **Log decisions.** Keep a short running log in `NOTES.md`: what was done, what broke, what's next.
- **Attribution is mandatory.** Most sources are CC-BY or ODbL. Every layer's source must appear in the map's attribution/credits panel (see section 6).
- **Be polite to free APIs.** Poll server-side, cache, and respect the intervals in section 4. Never let each browser client hit upstream APIs directly.

---

## 3. Architecture

```
┌──────────────────────────── Backend (Node/TypeScript) ───────────────────────────┐
│  connectors/<name>.ts  → poll upstream on interval → normalize → in-memory cache │
│  GET /api/<layer>      → serve cached, normalized GeoJSON / compact JSON          │
│  static/               → prebuilt assets (GTFS index, trees, tiles)               │
└───────────────────────────────────────────────────────────────────────────────────┘
                 ▲ poll every 10–60 s
┌──────────────── Frontend ────────────────┐
│  MapLibre GL JS (3D base map + buildings) │
│  deck.gl layers (vehicles, trees, radar)  │
│  Layer toggles + attribution panel        │
└───────────────────────────────────────────┘
```

**Default stack** (use living-dc's choices instead if they differ):

- Frontend: MapLibre GL JS + deck.gl, Vite, TypeScript
- Base map: OpenFreeMap vector tiles (free, no key) with 3D building extrusions from OSM
- Backend: Node.js + TypeScript (Fastify or Express), one connector module per data source
- Hosting: Cloudflare Workers + one Durable Object (chosen by the human over Fly.io, see NOTES.md); deploys from GitHub Actions

**Map defaults:** center `52.5200, 13.4050` (Mitte), zoom ~13, pitch ~60°. The area of interest is the Berlin city bounds, roughly `lon 13.08–13.76, lat 52.34–52.68`.

**Connector contract.** Each connector exports:

```ts
export interface Connector {
  id: string;                 // e.g. "vbb-vehicles"
  intervalMs: number;         // polling interval
  attribution: string;        // shown in the credits panel
  fetch(): Promise<unknown>;  // pull + normalize
}
```

If one connector fails, the others keep working; the layer just shows "stale" with the last-updated time.

---

## 4. Data sources

All endpoints were checked in December 2026. Verify each one when you first implement it, since URLs and schemas change.

### 4.1 Public transport: VBB (MVP)

| What | Endpoint | Notes |
|---|---|---|
| GTFS static (timetable, shapes, stops) | `https://unternehmen.vbb.de/fileadmin/user_upload/VBB/Dokumente/API-Datensaetze/gtfs-mastscharf/GTFS.zip` | Large file. Preprocess at build time, not on every request. Refresh weekly. |
| GTFS-Realtime (delays) | `https://production.gtfsrt.vbb.de/data` | CC-BY 4.0. Protobuf. Contains **TripUpdates (delays), not vehicle positions.** Poll every ~30 s. |

**Vehicle position estimation (this is the core algorithm):**

1. At build time, filter GTFS to Berlin bounds, then build a compact index: for each trip → shape polyline + ordered stop times + each stop's distance along the shape.
2. At runtime, for time `t`, find active trips (first departure ≤ t ≤ last arrival, on today's service calendar).
3. Apply the latest delay from GTFS-RT TripUpdates for that trip (propagate the last known stop delay forward).
4. Find the segment between the previous and next stop, interpolate the fraction of time elapsed, and map it to a point along the shape.
5. Output `{tripId, route, mode, lon, lat, bearing, delaySec}`. Color by mode (U-Bahn blue, S-Bahn green, tram red, bus purple, ferry teal, or follow VBB line colors).
6. Interpolate smoothly on the client between server updates.

Use the `gtfs-realtime-bindings` npm package to decode the protobuf.

### 4.2 Rain radar: DWD via Bright Sky (MVP)

| What | Endpoint | Notes |
|---|---|---|
| Rain radar | `https://api.brightsky.dev/radar?lat=52.52&lon=13.405` | Free, no API key. 5-minute precipitation grid (DWD RADOLAN). Includes recent past plus a short forecast. Add `format=plain` for an uncompressed integer grid during development. |
| Weather / alerts | `https://api.brightsky.dev/weather`, `/current_weather`, `/alerts` | Optional extras for an info panel. |

The grid uses a polar stereographic projection. Reproject to lon/lat (the Bright Sky docs explain the projection and bbox) and render it as an animated, semi-transparent raster or 3D rain particles. Poll every 5 minutes.

### 4.3 Bike sharing: nextbike (MVP)

| What | Endpoint | Notes |
|---|---|---|
| GBFS discovery | `https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json` | **Berlin uses network ID `bn`**, not the general `de` feed. Read `station_information` + `station_status` (+ `free_bike_status` if present). |
| Flex zone | `https://api.nextbike.net/reservation/geojson/flexzone_bn.json` | Optional: the free-floating zone polygon. |

Other operators (Lime, Bolt, Voi, Tier/Dott) may publish GBFS too; check the MobilityDatabase GBFS catalog. Poll every 60 s.

### 4.4 Planes (post-MVP)

| What | Endpoint | Notes |
|---|---|---|
| adsb.lol | `https://api.adsb.lol/v2/lat/52.52/lon/13.405/dist/40` | Free, no key (for now; a key may be required later). ODbL data. Docs: `https://api.adsb.lol/docs`. Poll every 10–15 s. |
| OpenSky (fallback) | `https://opensky-network.org/api/states/all?lamin=52.3&lomin=13.0&lamax=52.7&lomax=13.8` | OAuth2 client credentials. Limited daily credits (about 400 anonymous / 4,000 registered). |

Render planes at their real altitude (barometric altitude in feet → meters), with a heading-aligned model or icon.

### 4.5 River level: Spree / Havel (post-MVP)

| What | Endpoint | Notes |
|---|---|---|
| PEGELONLINE (federal waterways) | `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json` | Free REST/JSON. Find the gauges in and around Berlin (waters SPREE, HAVEL, LANDWEHRKANAL, etc.), then call `stations/<uuid>.json?includeTimeseries=true&includeCurrentMeasurement=true`. |
| Wasserportal Berlin | `https://wasserportal.berlin.de` | State gauge network: level, flow, water temperature. Use it if PEGELONLINE coverage inside the city is thin. |

Berlin has no tide and the level changes are small, so **exaggerate the vertical change visually** (e.g. ×20) and show the real value in a tooltip. Poll every 15 minutes.

### 4.6 Trees (post-MVP)

| What | Endpoint | Notes |
|---|---|---|
| Baumbestand Berlin (WFS) | `https://gdi.berlin.de/services/wfs/baumbestand` | Street trees + park trees. ~900k records, though not all have coordinates. CRS **EPSG:25833**, so reproject to EPSG:4326. Includes species group, planting year and height. |
| Reference code | https://github.com/technologiestiftung/giessdenkiez-de-tree-data | CityLAB's "Gieß den Kiez" has a working WFS → GeoJSON download script. |

Static data: download once at build time, convert to a compact binary or vector tiles, and render with deck.gl (instanced trunk + crown, size scaled by height). Refresh monthly at most.

### 4.7 Official 3D buildings (post-MVP)

| What | Endpoint | Notes |
|---|---|---|
| LoD2 building model | `https://gdi.berlin.de/data/a_lod2/atom/` | 500k+ buildings with real roof shapes, CityGML, open data. **Many GB.** |
| 3D mesh portal | Berlin 3D Downloadportal (via the Geodatensuche Berlin portal) | Textured mesh tiles, an alternative to LoD2. |

Convert CityGML → **3D Tiles** once (e.g. with `citygml-tools` + `py3dtiles`, or another CityGML-to-3D-Tiles pipeline). Host the tiles as static files (object storage), and load them with deck.gl's `Tile3DLayer`. This step is heavy; if it exceeds the session's resources, document the pipeline in `NOTES.md` and flag it for the human to run locally or in CI. Until then, keep the OSM extrusions.

### 4.8 Car traffic (post-MVP, limited data)

| What | Source | Notes |
|---|---|---|
| Traffic detectors | Berlin Open Data portal (`daten.berlin.de`), from the "Digitale Plattform Stadtverkehr" / VIZ Berlin | Vehicle counts and speeds at counting stations. Search the portal for "Verkehrsdetektion". |
| Bike counters | VIZ Berlin | ~20 stations, updated **once a day**, so use for daily stats only. |
| Average traffic volumes | Geoportal Berlin ("Verkehrsmengen DTVw") | Static yearly volumes; can serve as a baseline glow on main roads. |

Live, citywide congestion (floating car data) is **not** available as raw open data. MVP approach: color main roads by detector speeds where available, with the yearly volumes as the baseline. A commercial free tier (TomTom/HERE) is optional and needs a key; ask the human before adding one.

### 4.9 Clouds (post-MVP)

| What | Endpoint | Notes |
|---|---|---|
| Open-Meteo, DWD ICON | `https://api.open-meteo.com/v1/dwd-icon?latitude=52.52&longitude=13.405&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high` | Free, no key for non-commercial use. Query a coarse grid of points over Berlin and render volumetric/billboard clouds at the matching heights. |

### 4.10 Boats (experimental, last)

| What | Source | Notes |
|---|---|---|
| AIS | `aisstream.io` (WebSocket, free API key) | Inland coverage inside Berlin may be thin. Test first and report what you actually receive. |
| BVG ferries | GTFS (route_type 4 / 1000-series) | Fallback: estimate ferry positions from the timetable, same as buses. |

---

## 5. Polling and caching summary

| Layer | Upstream interval | Client refresh |
|---|---|---|
| Transit delays (GTFS-RT) | 30 s | Positions recomputed every 5 s, interpolated per frame |
| Rain radar | 5 min | 5 min (animate frames locally) |
| Bike share | 60 s | 60 s |
| Planes | 10–15 s | 10 s with client interpolation |
| River level | 15 min | 15 min |
| Clouds | 1 h | 1 h |
| Traffic detectors | per source update (5–15 min) | same |
| GTFS static, trees, buildings | build time (weekly/monthly) | static |

---

## 6. Attribution (show in the app's credits panel)

- Public transport data: © VBB Verkehrsverbund Berlin-Brandenburg GmbH (CC-BY 4.0)
- Weather and radar: © Deutscher Wetterdienst (DWD), via Bright Sky
- Cloud forecasts: Open-Meteo, DWD ICON model
- Bike share: nextbike Berlin (GBFS, CC0 1.0)
- Aircraft: adsb.lol (ODbL) / The OpenSky Network
- Water levels: PEGELONLINE, Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV)
- Trees, 3D buildings, traffic: Geoportal Berlin / Senatsverwaltung Berlin, Open Data
- Historic aerial photographs 1928, 1938, 1953: Geoportal Berlin (dl-de/zero-2.0)
- Base map: © OpenStreetMap contributors, OpenFreeMap
- Food & drink, weekly markets: © OpenStreetMap contributors (ODbL), via Overpass API
- EV charging stations: © OpenStreetMap contributors (ODbL), via Overpass API
- Christmas markets: Senatsverwaltung für Wirtschaft, Energie und Betriebe / berlin.de (CC BY)
- Landmarks: Wikidata (CC0); descriptions: Wikipedia (CC BY-SA 4.0)
- Road closures and roadworks: VIZ Berlin
- E-scooters: Dott (GBFS); Call a Bike: Deutsche Bahn via MobiData BW
- Air quality: Berlin BLUME / Umweltbundesamt
- Power mix: Energy-Charts (Fraunhofer ISE)
- Satellites: CelesTrak; ISS: wheretheiss.at
- Concept: inspired by Living DC (asbadatala) and Living Boston (Philip Anderson)

Check each source's exact license text when implementing it and update this list.

---

## 7. Roadmap (the build loop works through this, top to bottom)

### Phase 0: Setup
- [x] Clone and study `asbadatala/living-dc`; summarize its stack, connector pattern and deploy setup in `NOTES.md`
- [x] Scaffold the project (frontend + backend + connector interface), reusing living-dc's structure
- [x] Berlin base map in 3D (OpenFreeMap + OSM building extrusions), centered on Mitte
- [ ] Deploy to Cloudflare Workers and record the public URL in `NOTES.md`

### Phase 1: MVP
- [x] Rain radar layer (Bright Sky), animated
- [x] Bike share layer (nextbike `bn`), stations colored by availability
- [x] GTFS static preprocessing (Berlin filter, compact trip/shape index)
- [x] GTFS-RT delay ingestion
- [x] Vehicle position estimation and moving vehicles on the map
- [x] Layer toggles, attribution panel, "last updated" per layer
- [ ] **MVP check:** deployed URL shows all three layers with live data. Write a short status report in `NOTES.md`.

### Phase 2: More life
- [x] Planes (adsb.lol) at real altitude
- [x] River level on Spree/Havel (PEGELONLINE), visually exaggerated
- [x] Trees from Baumbestand Berlin
- [x] Clouds (Open-Meteo ICON)
- [ ] Traffic glow from detector data + yearly volumes

### Phase 3: Polish
- [ ] Official LoD2 buildings as 3D Tiles (or a documented pipeline for the human)
- [x] Day/night lighting from the real sun position
- [x] Info popups (line, delay, bikes free, flight number, tree species)
- [ ] Performance pass (target 60 fps on a mid-range laptop)
- [ ] Boats (experimental)

---

## 8. Setup for the human (one-time, not for the agent)

### 8.1 Cloud environment network allowlist

In Claude Code on the web, edit the environment → Network access → **Limited**, keep **Allow package managers** checked, and add:

```
production.gtfsrt.vbb.de
unternehmen.vbb.de
api.brightsky.dev
api.open-meteo.com
gbfs.nextbike.net
api.nextbike.net
api.adsb.lol
opensky-network.org
auth.opensky-network.org
www.pegelonline.wsv.de
wasserportal.berlin.de
gdi.berlin.de
fbinter.stadt-berlin.de
daten.berlin.de
tiles.openfreemap.org
stream.aisstream.io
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

Add more as the agent reports blocked hosts in `NOTES.md`.

### 8.2 Secrets

Store these as **network secrets** (not plain environment variables):

- GitHub repository secrets (not this environment): `CLOUDFLARE_API_TOKEN` ("Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`
- later, optional: `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`, `AISSTREAM_API_KEY`

### 8.3 First session prompt

> Read CLAUDE.md fully. Work through Phase 0 and Phase 1 of the roadmap until the MVP check passes and the app is live on Cloudflare. Test every layer against the real feeds. Record progress, blocked hosts and the public URL in NOTES.md.

Run it in **Auto** permission mode so it doesn't stop for approvals.

### 8.4 Scheduled task prompt (the build loop)

Schedule this every few hours, after the MVP is live:

> Read CLAUDE.md and NOTES.md. Take the first unchecked roadmap item, implement it, and test it against the live data. Tick it off in CLAUDE.md, log what you did in NOTES.md, and open a PR. If you're blocked (missing host, missing secret, a step too heavy for this environment), write exactly what's needed in NOTES.md under "Needs human" and stop.

Review and merge the PRs whenever you like; each run builds on `main`.
