# Living Berlin

A live 3D map of Berlin: U-Bahn, S-Bahn, trams, buses and regional trains moving on the map, nextbike stations, and the
DWD rain radar, all from free open data. Modelled on [Living DC](https://github.com/asbadatala/living-dc), itself built on
Philip Anderson's Living Boston.

![Living Berlin: live vehicles, bike stations and rain radar over Mitte](docs/preview.png)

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

| Layer | Source | Server polls |
|---|---|---|
| Public transport | VBB GTFS (weekly) + GTFS-RT TripUpdates | 30 s |
| Bike share | nextbike Berlin GBFS | 60 s |
| Rain radar | DWD RADOLAN via Bright Sky | 5 min |

Browsers only talk to this server, never to the upstream APIs.

## Deploy

`fly deploy` (see `fly.toml`). One shared-CPU machine with 1 GB RAM is enough.

## Credits

Public transport: © VBB Verkehrsverbund Berlin-Brandenburg GmbH (CC BY 4.0). Rain radar: © Deutscher Wetterdienst,
via Bright Sky. Bike share: nextbike Berlin (CC0 1.0). Base map: © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles.
