# Classic map → 3D engine: feature parity

The site root is the Three.js engine (`engine/`, Living Boston's renderer). The MapLibre app it replaced lives on at
`/classic/` (`web/`). This file lists every feature of the classic app and where it is in the engine.

Status: **ported** (the engine had it, or an equivalent), **other agent** (being ported by another work stream:
visual quality, follow camera, transit, HUD), **done here** (ported in this pass, mostly `engine/web/src/berlin/extras/`),
**partial** or **not possible** (with the reason).

## 1. Data feeds (`/api/*`): every Worker feed and where it shows

| Feed (server connector) | Classic layer | Engine | Status |
|---|---|---|---|
| `/api/transit/*`, `vbb-gtfsrt` | `layers/transit.ts`, `feeds/stations.ts` | `berlin/transit/feed.ts` → layers *U-Bahn, S-Bahn & trams*, *Regional trains*, *Buses*, *Ferries & boats*, *Stations & stops* | other agent (transit) |
| `/api/bikes` (nextbike) | `layers/bikes.ts` | `adapters/bikeshare.ts` → *Bike & scooter sharing* | ported |
| `/api/feeds/callabike` | `feeds/sharing.ts` | `adapters/bikeshare.ts` | ported |
| `/api/feeds/dott-scooters` | `feeds/sharing.ts` | `adapters/bikeshare.ts` (250 m clusters) | ported |
| `/api/feeds/dott-zones` | `feeds/sharing.ts` (no-parking floors) | `extras/scene3d.ts` Zones3D → layer *E-scooter no-parking zones* (red: no parking, amber: hubs only; close up) | **done here** |
| `/api/radar` (Bright Sky RADOLAN) | `layers/radar.ts`, `ui/timeline.ts` | `adapters/radar.ts` drape + `feeds/radar-loop.ts`; timeline `extras/panels.ts` (observed + 2 h forecast, play, scrub, Space) | ported; timeline **done here** |
| `/api/weather` (Bright Sky) | `layers/weather.ts`, `layers/atmosphere.ts` | `adapters/weather.ts` → env `weather` → `main.ts` sky(): rain/snow particles, lightning, fog (visibility), wet streets, snow cover | ported (see §4) |
| `/api/clouds` (Open-Meteo ICON) | `layers/atmosphere.ts` | `adapters/weather.ts` → cloud cover, layer *Clouds (DWD ICON)* | ported |
| `/api/feeds/dwd-warnings` | `feeds/warnings.ts` | `adapters/warnings.ts` → *DWD weather warnings* | ported |
| `/api/feeds/adsb-aircraft` | `feeds/aircraft.ts` | `adapters/aircraft.ts` → *Planes & helicopters* (real altitude) | ported |
| `/api/feeds/pegelonline` | `feeds/rivers.ts` | `adapters/rivers.ts` → *River & canal levels* | ported |
| `/api/feeds/air-quality` | `feeds/air.ts` | `adapters/air.ts` → *Air quality (BLUME)* | ported |
| `/api/feeds/celestrak` | `feeds/space.ts` | `adapters/space.ts` → *ISS & satellite passes* | ported (passes as events; no sky dome) |
| `/api/feeds/energy-charts` | `feeds/power.ts` (HUD stats) | `adapters/power.ts` → env `power` → Power grid panel (More menu, `openPowerPanel()`) | **done here** |
| `/api/feeds/viz-roadworks` | `feeds/roadworks.ts` | `adapters/roadworks.ts` → *Road closures & hazards*, *Roadworks* | ported |
| `/api/feeds/viz-traffic`, `viz-traffic-net` | `feeds/traffic.ts` | `adapters/traffic.ts` → *Live traffic (VIZ Berlin)*, plus the simulated *Street traffic* | ported |
| `/api/feeds/city-markets` | `feeds/city-markets.ts` | `adapters/markets.ts` + `city/markets3d.ts` (3D trees, beacons) | ported; glyphs now visible from city zoom |
| `/api/feeds/wikidata-landmarks` | `feeds/city-landmarks.ts` | `adapters/landmarks.ts` → *Landmarks*, *Museums* | ported |
| `/api/feeds/osm-food` | `feeds/city-food.ts` | `adapters/food.ts` → *Food & drink (close up)* | ported |
| `/api/feeds/berlin-wall` | `feeds/wall.ts`, `wall-pieces.ts`, `wall-sectors.ts` | `adapters/wall.ts` + `city/wall3d.ts`, `city/sectors3d.ts` | ported; course visible from city zoom |
| `/api/feeds/wikipedia-tours` | `ui/tours.ts`, `feeds/viewpoints.ts` | `adapters/landmarks-tours.ts` → tours; `adapters/viewpoints.ts` → viewpoint cards | ported; viewpoints **done here** |
| `/api/feeds/bvg-radar` | (transit) | `berlin/transit/` | other agent |
| Geoportal 1953 aerial WMS | `feeds/wall-aerial.ts` | `city/index.ts` AERIAL_1953 in "the ground in the past" | ported |
| Baked: trees, LoD2/OSM buildings, landmarks 3D, far buildings, BER | `feeds/trees.ts`, `buildings3d.ts`, `landmarks3d.ts` | the bake (`engine/cities/berlin/city/`, b/m/t tiles out to ±25 km) | ported (other agent: visual quality) |

## 2. Layers (`engine/web/src/live/layers.ts`)

Living Boston's layers with no Berlin source were removed: Amtrak, 311, buoys/tides wording, notices to mariners,
groundwater, webcams, crashes, bike/traffic counters, games, concerts, museums-talks events, neighbourhood events,
venues, public art, EV charging, development permits, public meetings, outages, safety reports, wildlife, internet &
radio, transit alerts. Every remaining layer has a Berlin name and is fed. Ids are unchanged (the HUD uses them).
New layers: *Viewpoints & sunset*, *E-scooter no-parking zones*. Group "Harbor & sky" is now "Sky & water".

Visible from city zoom (glyph `far`, metres per pixel; the whole-city view is about 18): Christmas markets 24
(per entity, `props.mark.far`; weekly markets 3), Berlin Wall course 60, major Wall memorials 9, Wall pieces 12,
Divided Berlin 40, viewpoints 16. Markets, Wall and Wall pieces are on by default. The 3D Christmas trees and Wall
elements already scale up with distance (`city/markets3d.ts`, `city/wall3d.ts`).

## 3. Interface (`web/src/ui/*`)

| Classic feature | Engine | Status |
|---|---|---|
| Brand block, clock, weather chip (`brand.ts`) | masthead in `ui/app.ts`; brand card | other agent (HUD) |
| Layer dock with stats (`dock.ts`, `layerinfo.ts`) | Layers drawer; dock | other agent (HUD) |
| Focus rail: All · Bus · Tram · U · S · Bikes (`focusbar.ts`) | mode rail | other agent (HUD / transit) |
| Focus bar **More menu**: fly to, fly-through, 2D/3D, north, tutorial, credits | top bar "⋯" More button (`extras/index.ts`): fly-through, ambient, 2D/3D, north up, views 1–8, tours as films, viewpoints, Divided Berlin, Near me, power, tutorial, shortcuts, share link | **done here** |
| Info card, photo credit (`card.ts`, `card-photo.ts`) | details panel, "From Wikipedia" box | ported; vehicle cards: other agent (HUD) |
| Search + departure boards (`search.ts`) | search drawer | other agent (HUD) |
| Camera views 1–8 (`camera.ts` PRESETS) | keys 1–8, More menu chips, added to Places → Views and to ambient mode | **done here** |
| Fly-through (slow orbit, resumes after 5 s) | `O`, More menu, `toggleFlythrough()` | **done here** |
| 2D/3D and north reset | `V` / `N`, More menu, `toggle2D()`, `northUp()` | **done here** (N existed) |
| Follow cam | `engine/camera.ts`, `ui/app.ts` | other agent (follow camera) |
| Ambient / screensaver (`ambient.ts`) | engine's own `setAmbient()` (trains, planes, boats, views); Berlin's camera views and 14 best-known landmarks added to its views | ported + **done here** |
| Guided tours (`tours.ts`, `tour-data.ts`) | engine tours (`live/tours.ts`, `city/tours.ts`) + tour bar; each stop now flies on its classic per-stop shot with a cinematic path and orbits while read; **tour as a film** (`C`, `startCinematic()`) | ported + **done here** |
| Tour stop "how to get there by transit" (`tour-data.ts` rankRides) | walking time to the next stop only | partial: needs the transit worker's station search (HUD/transit) |
| Viewpoints with sunset / golden hour (`feeds/viewpoints.ts`) | layer, 3D beams, card with sun times and sunset direction, golden sunset ray, bar with *Look from here* / *Face the sunset* / *Overview* | **done here** |
| Intro tutorial (`tutorial.ts`) | spotlight tutorial on the engine's controls; "Show me around" on the first-visit welcome card; More menu; `startTutorial()` | **done here** (offered, not forced, as the engine already shows a welcome card) |
| Shareable camera links (`permalink.ts`) | `#lat,lon,zoom,bearing,pitch` read and written (classic format: links work in both apps); MapLibre `#zoom/lat/lon` and the engine's old metric `#x,z,dist,az,tilt` still open; hashchange flies | **done here** |
| Keyboard shortcuts + `?` list (`overlays.ts`) | `?` list (`openShortcuts()`), keys 1–8 O V N B G C Space added to the engine's / L P T M H U N Esc | **done here** |
| Credits drawer (`overlays.ts`) | About → Sources, Data sources drawer | ported |
| Near me (`nearby.ts`) | `G`, More menu, `openNearMe()`: device position or map centre with an honest note; stations, bikes/scooters, food open now, landmarks, Wall, markets, weather | **done here** (departures: tap the station) |
| Pick list when a tap hits several things | list at the tap point (glyphs, vehicles, 3D trees / Wall pieces) | **done here** |
| Rain radar timeline (`timeline.ts`) | timeline bar while the radar layer is on: play/pause, scrub, observed vs forecast, Space | **done here** |
| Divided Berlin (`divided.ts`) | layer *Divided Berlin* (sectors, crossings, Wall, pieces, 1953 photos, overview flight) in `city/index.ts`; `B`, More menu, `openDividedView()` | ported + **done here**; partial: other layers are not dimmed |
| Power mix (`feeds/power.ts`) | Power grid panel | **done here** |
| Loading skyline (`loading.ts`, `boot.ts`) | engine boot screen (`cities/berlin/boot.svg` if present) | ported |

## 4. Weather in 3D (classic `layers/atmosphere/*`)

Driven by `adapters/weather.ts` (Bright Sky observation + Open-Meteo ICON grid) through `main.ts` sky():
rain and snow particles (`engine/weather.ts`, `weather.rain` / `weather.snow` from `precipMmH`, `snowMmH`, `wx`),
lightning in thunderstorms (`wx === 'thunder'`), fog from visibility, cloud cover from the ICON grid, wet streets,
snow cover from the snow depth. The radar drape shows where it rains. Snow only falls while the observation says it
snows; Time → Season & weather preview → Snow shows it (verified: `weather.snow` 0.85, flakes visible). Live on
14 Dec 2026 Bright Sky reported `sleet` at 0 °C with 0 mm/h, which drew nothing, so `main.ts` now maps sleet to light
snow + drizzle (`snow ≥ 0.3`, `rain ≥ 0.12`).
Not ported: the classic's "is it raining where the camera looks" from the radar grid (the engine uses the city-wide
observation), drifting cloud billboards (the engine draws its own cloud shells).

## 5. Exported functions (for the HUD's menus), `engine/web/src/berlin/extras/index.ts`

`startCinematic(tourId?)`, `stopCinematic()`, `toggleFlythrough(on?)`, `toggleAmbient()`, `startTutorial()`,
`toggle2D()`, `northUp()`, `openShortcuts()`, `openDividedView(on?)`, `openPowerPanel()`, `openNearMe()`,
`openViewpoints()`, `flyToPreset(key)`, `copyShareLink()`, `toggleRadarPlay()`, and `PRESETS`.
