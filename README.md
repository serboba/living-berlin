# Living Berlin

A live 3D map of Berlin (https://living-berlin.pages.dev): U-Bahn, S-Bahn, trams, buses and regional trains moving on
the map, bikes and scooters, rain radar and weather, planes, river levels, air quality, trees, official 3D buildings and
the Berlin of 1928–1989, all from free open data (full list below). Modelled on [Living DC](https://github.com/asbadatala/living-dc), itself built on
Philip Anderson's Living Boston.

Vehicle positions are estimated from the VBB timetable plus live delay predictions (GTFS-Realtime), not GPS. Not for navigation.

## Run it

Needs Node 22.12+.

```sh
npm install
npm run build-gtfs   # download VBB GTFS (~90 MB) and build data/transit-index.json.gz (~40 s)
npm run build        # typecheck + build the web app into dist/
npm start            # http://127.0.0.1:8787
```

For development, `npm run dev` runs the server (port 8787) and Vite (http://localhost:5173) together. If the index is
missing or older than a week the server rebuilds it by itself.

`npm test` runs the engine tests. `DISABLE_CONNECTORS='^nextbike$'` (a regex) turns feeds off.

## How it works

See [CLAUDE.md](CLAUDE.md) for the spec and roadmap and [NOTES.md](NOTES.md) for the build log, architecture and gotchas.

**Browsers never call the upstream APIs.** One Cloudflare Durable Object polls each source on its own interval, caches
the result and serves it to every visitor, so the number of upstream requests does not grow with the number of
visitors. It only polls while someone is watching: after 10 minutes without visitors it stops, and the next visit
gets the last saved snapshot at once. Vehicle positions are computed in the browser (a Web Worker) from the weekly
timetable index plus the live delays.

## Data sources

Every source the app uses. Licences and conditions are in [DATA_LICENSES.md](DATA_LICENSES.md); the app shows the
same credits under More → Data & credits.

### Live (polled by the Worker)

| Layer | Source | Host | Worker polls |
|---|---|---|---|
| Transit delays | VBB GTFS-Realtime (TripUpdates) | `production.gtfsrt.vbb.de` | 30 s |
| Transit live positions (where reported) | BVG HAFAS radar via transport.rest | `v6.bvg.transport.rest` | 30 s |
| Rain radar | DWD RADOLAN via Bright Sky | `api.brightsky.dev` | 5 min |
| Current weather | DWD via Bright Sky | `api.brightsky.dev` | 10 min |
| Weather warnings | DWD via Bright Sky | `api.brightsky.dev` | 10 min |
| Clouds | Open-Meteo, DWD ICON model | `api.open-meteo.com` | 1 h |
| Bike share | nextbike Berlin GBFS (network `bn`) | `gbfs.nextbike.net` | 5 min (discovery file once a day) |
| Call a Bike | Deutsche Bahn Connect via MobiData BW (GBFS) | `api.mobidata-bw.de` | 4 min |
| E-scooters, parking zones | Dott Berlin GBFS | `gbfs.api.ridedott.com` | 5 min; zones 6 h |
| Aircraft | adsb.lol | `api.adsb.lol` | 3 min without a key (15 s with one); planes are dead-reckoned in between |
| River levels | PEGELONLINE (WSV) | `www.pegelonline.wsv.de` | 15 min, one request (the trend history is kept, not re-downloaded) |
| Air quality | BLUME (Berlin), Umweltbundesamt | `luftdaten.berlin.de`, `luftdaten.umweltbundesamt.de` | 20 min |
| Power mix and prices | Energy-Charts (Fraunhofer ISE), SMARD | `api.energy-charts.info` | 15 min |
| Roadworks and closures | VIZ Berlin | `api.viz.berlin.de` | 5 min |
| Live traffic (Verkehrslage) | VIZ Berlin / VMZ | `api.viz.berlin.de` | 3 min |
| Traffic volumes (DTVw) | Geoportal Berlin | `gdi.berlin.de` | daily cache |
| Satellites, ISS | CelesTrak, wheretheiss.at | `celestrak.org`, `api.wheretheiss.at` | 2 h cache |
| Christmas markets | berlin.de (Senatsverwaltung WEB) | `www.berlin.de` | 1 h |
| Food & drink, weekly markets, EV chargers, Wall pieces | OpenStreetMap via Overpass | `maps.mail.ru` | 1 h (food, markets, chargers); weekly (Wall) |
| Landmarks | Wikidata, Wikipedia, Wikimedia Commons | `query.wikidata.org`, `*.wikipedia.org` | weekly cache |
| Tour texts and photos | Wikipedia, Wikimedia Commons | `en.wikipedia.org`, `de.wikipedia.org` | weekly cache |
| Berlin Wall course and memorials | Geoportal Berlin WFS + Wikipedia | `gdi.berlin.de` | weekly cache |

### Baked at build time (static files)

| What | Source |
|---|---|
| Timetable, routes, shapes, stops | VBB GTFS (`unternehmen.vbb.de`), rebuilt weekly |
| 3D buildings | Official LoD2 model, Geoportal Berlin (`gdi.berlin.de/data/a_lod2`) |
| Trees | Baumbestand Berlin, Geoportal Berlin (`gdi.berlin.de`) |
| Ground, roads, water, far buildings | © OpenStreetMap contributors |
| Aerial photos 1928, 1938, 1953 | Geoportal Berlin (dl-de/zero-2.0) |
| Sectors 1945–1990, border crossings | Geoportal Berlin ALKIS Ortsteile, Wikidata, OpenStreetMap, Wikipedia |
| Classic 2D map (`/classic/`) | OpenFreeMap / OpenMapTiles vector tiles (`tiles.openfreemap.org`) |

## Deploy

Production runs on **Cloudflare Workers**: static assets for the web app and the transit index, one Durable Object
that polls every feed (`cf/`). GitHub Actions deploys `main` and rebuilds the timetable weekly; it needs the
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets (Workers Paid plan). To try the Cloudflare
version locally: `npm run dev:cf` (wrangler dev). The Dockerfile still builds a self-hostable Node image.

## Credits

Every source, its licence and its conditions (and the feeds whose terms are not stated) are listed in
[DATA_LICENSES.md](DATA_LICENSES.md). Independent project, not affiliated with VBB, BVG, S-Bahn Berlin, DWD or the
State of Berlin.

Share a view: the URL hash holds the camera (`#lat,lon,zoom,bearing,pitch`). Keys: `?` help, `L` layers, `/` search,
`M` ambient mode (the camera wanders on its own; for a screen on the wall), `H` hide the interface.
