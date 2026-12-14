# Data licences and attribution

The MIT licence in [LICENSE](LICENSE) covers the code in this repository. It does not cover data. Every source keeps
its own terms. The credits panel in the app (More → Data & credits) lists them live: the server builds that list from
each connector's `attribution` plus `STATIC_CREDITS` in `server/src/core/api.ts`. This file records the conditions
behind those lines. Layout adapted from Living Boston's DATA_LICENSES.md (MIT, © 2026 Living Boston contributors).

Living Berlin is an independent project. It is not affiliated with or endorsed by VBB, BVG, S-Bahn Berlin, Deutsche
Bahn, DWD, nextbike, Dott or the State of Berlin. It is not for navigation, safety or travel decisions. Each info
card shows whether what it describes is **observed** (measured or reported: ADS-B, gauges, dock counts), **estimated**
(computed: vehicle positions from the timetable plus live delays, satellites from orbital elements), **scheduled**
(published plans or opening hours) or **simulated** (street cars).

## Live layers

| Layer | Source | Licence | Conditions / notes |
|---|---|---|---|
| Public transport (timetable) | VBB GTFS, `unternehmen.vbb.de` | CC BY 4.0 | Credit "© VBB Verkehrsverbund Berlin-Brandenburg GmbH". Built weekly into `data/transit-index.json.gz`. |
| Public transport (delays) | VBB GTFS-Realtime, `production.gtfsrt.vbb.de` | CC BY 4.0 | TripUpdates only; positions are estimated by us. |
| Live vehicle movements | BVG HAFAS "radar" via `v6.bvg.transport.rest` (derhuerst) | Not stated | See "Feeds whose terms are not stated". Positions are HAFAS's own estimate, not GPS. |
| Rain radar | DWD RADOLAN via Bright Sky (`api.brightsky.dev`) | DWD: CC BY 4.0 (GeoNutzV) | Credit "© Deutscher Wetterdienst". Bright Sky itself is MIT. |
| Weather, weather warnings | DWD via Bright Sky | CC BY 4.0 | Same as above. |
| Clouds | Open-Meteo, DWD ICON model (`api.open-meteo.com`) | CC BY 4.0 | Free API tier is for non-commercial use. |
| Bike share | nextbike Berlin GBFS (`gbfs.nextbike.net`, network `bn`) | CC0 1.0 | Credit given anyway. |
| E-scooters, parking zones | Dott Berlin GBFS (`gbfs.api.ridedott.com`) | CC BY 4.0 | Credit "Dott". |
| Call a Bike | Deutsche Bahn Connect GmbH, via MobiData BW (`api.mobidata-bw.de`) | dl-de/by-2.0 | Credit the provider and the licence. |
| Aircraft | adsb.lol (`api.adsb.lol`) | ODbL 1.0 | Share-alike for the database; we show positions only and credit adsb.lol. Keyless quota ~500 requests/day. |
| Water levels | PEGELONLINE, WSV (`www.pegelonline.wsv.de`) | dl-de/zero-2.0 | No conditions; credited anyway. |
| Air quality | Berliner Luftgüte-Messnetz (BLUME), SenMVKU; Umweltbundesamt | dl-de/by-2.0 | Credit both. |
| Power mix and prices | Energy-Charts (Fraunhofer ISE); Bundesnetzagentur / SMARD.de | CC BY 4.0 | |
| Satellites | CelesTrak (T.S. Kelso); ISS fallback `api.wheretheiss.at` | No formal licence; public data | Positions computed in the browser with satellite.js (SGP4). |
| Roadworks and closures | VIZ Berlin, Digitale Plattform Stadtverkehr (`api.viz.berlin.de`) | dl-de/by-2.0 | |
| Live traffic (Verkehrslage) | VIZ Berlin / SenMVKU; data basis VMZ Berlin, HERE Europe B.V. (`api.viz.berlin.de`, WFS `mdh:vmzlos-step`) | Not stated | See "Feeds whose terms are not stated". |
| Traffic volumes (DTVw) | Geoportal Berlin, Verkehrsmengen DTVw (`gdi.berlin.de`) | dl-de/zero-2.0 | Baseline glow and car density. |
| Street cars | Simulated | – | No open per-vehicle data exists; cars are placed from DTVw × time of day and the live VIZ speeds. Labelled "Simulated". |

## Static and reference layers

| Layer | Source | Licence | Conditions / notes |
|---|---|---|---|
| Base map, 3D building extrusions | © OpenStreetMap contributors, via OpenFreeMap / OpenMapTiles (`tiles.openfreemap.org`) | ODbL 1.0 (data), OpenMapTiles schema CC BY 4.0 | The map attribution control must stay visible (it does, also in hidden-interface and ambient modes). |
| Food & drink, weekly markets, viewpoint hours, Berlin Wall memorials | © OpenStreetMap contributors, via Overpass API (`maps.mail.ru`) | ODbL 1.0 | Opening hours are indicative ("Scheduled"). |
| Christmas markets | Senatsverwaltung für Wirtschaft, Energie und Betriebe / berlin.de | CC BY | |
| Landmarks | Wikidata | CC0 | |
| Landmark photos | Wikimedia Commons (main image, Wikidata P18; licence + author from the Commons API) | Per file: only CC0, public domain, CC BY, CC BY-SA or Free Art License are used | Each card shows "Photo: author, licence via Wikimedia Commons", linking the file page and the licence. Thumbnails load from `upload.wikimedia.org` / `thumb.wikimedia.org`. |
| Landmark, tour and memorial texts; tour photos | Wikipedia (`en.` / `de.wikipedia.org`), Wikimedia Commons | CC BY-SA 4.0 (text); photos under their own licence | Each text links to its article; each photo credits its author and links its file page. |
| Trees | Baumbestand Berlin, Geoportal Berlin (`gdi.berlin.de`) | dl-de/zero-2.0 | |
| Official 3D buildings (LoD2) | Senatsverwaltung für Stadtentwicklung, Bauen und Wohnen, Geoportal Berlin (`gdi.berlin.de/data/a_lod2`) | dl-de/zero-2.0 | |
| Berlin Wall course 1989 | Geoportal Berlin / SenSBW, Forum für Geschichte und Gegenwart e.V. | dl-de/zero-2.0 | |
| Aerial photos 1953 | Geoportal Berlin / SenSBW, "Luftbilder 1953, Maßstab 1:22 000" | dl-de/zero-2.0 | |
| Sectors 1945–1990 (merged at build time) | Geoportal Berlin, ALKIS Ortsteile WFS (`gdi.berlin.de/services/wfs/alkis_ortsteile`) | dl-de/zero-2.0 | Grouped into the pre-2001 boroughs; sector history text from Wikipedia (CC BY-SA 4.0). |
| Border crossings 1961–1989 | Positions: Wikidata (P625) / OpenStreetMap ways ∩ 1989 course; facts: Wikipedia "Berlin border crossings" | CC0 / ODbL / CC BY-SA 4.0 | |
| Surviving Wall pieces | © OpenStreetMap contributors, via Overpass API; photos Wikimedia Commons | ODbL 1.0; photo licences per file | |

Licence texts: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/),
[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/),
[dl-de/by-2.0](https://www.govdata.de/dl-de/by-2-0), [dl-de/zero-2.0](https://www.govdata.de/dl-de/zero-2-0).

## Feeds whose terms are not stated

Included because they are openly published and this is a small, non-commercial, independent project that polls
politely from one server and credits the source. Any of them can be switched off with `DISABLE_CONNECTORS` (a regex
of connector ids), and **we will remove one on request from its publisher.**

- **BVG HAFAS radar via `v6.bvg.transport.rest`** (connector `bvg-radar`): a community API by Jannis R (derhuerst) in
  front of BVG's HAFAS. No data licence is stated for the HAFAS output; the API asks for at most ~100 requests/minute
  (we make a few tiled calls every 30 s, server-side only).
- **VIZ Berlin "Verkehrslage"** (connector `viz-traffic`): the CSW record says "no access restrictions" but names no
  licence; the data basis is VMZ Berlin / HERE. Recorded under "Needs human" in NOTES.md.
- **CelesTrak** orbital elements and **wheretheiss.at**: public, no formal data licence.

## Not used

- **OpenSky Network**: needs an account (OAuth2 client credentials) and limits daily credits; adsb.lol is used instead.
- **aisstream.io** (boats): needs an API key; not set up.
- **Commercial traffic (TomTom, HERE APIs)**: need keys and have commercial terms; not used.
- **Live traffic detectors** (VIZ SensorThings `FROST-Server-TEU`): no observations after mid-2025, so not used.
- **GPS positions of BVG/S-Bahn vehicles**: not published as open data.
