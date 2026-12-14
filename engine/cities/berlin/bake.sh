#!/bin/sh
# Berlin's own recipe: the generic worldwide bake (OpenStreetMap with building:parts and roof shapes, Overture, open
# elevation tiles) plus what Berlin publishes itself:
#   - the official LoD2 building model (gdi.berlin.de, dl-de/zero-2.0) over the centre (LOD2_AREA=core, the default),
#     the whole city (LOD2_AREA=all: 925 tiles, ~4.3 GB of zips, streamed one at a time, ~2.5 h) or E0,N0,E1,N1 in km
#   - the classic app's curated landmark models (LANDMARKS3D, default ../web/src/assets/landmarks3d.bin.gz when this
#     engine lives in berlin-experimental/engine) with their materials and labels
#   - Baumbestand Berlin, ~960,000 street and park trees with height and crown (dl-de/zero-2.0)
#   - VBB's GTFS (bake.json "gtfs") for rail and tram lines with tunnels and viaducts
# Run through `CITY=berlin npm run bake` (tools/bake.sh), which sets ROOT, G (downloads, .geo/berlin) and OUT (tiles).
# Needs: uv (or python3.12 + pip), curl, ~2 GB disk, ~6 GB RAM, ~50 min on 4 busy cores (the first run downloads
# ~1.2 GB: OSM 185 MB, Overture 150 MB, LoD2 core ~700 MB, deleted tile by tile, GTFS 85 MB, trees ~60 MB of CSV).
# Every download is cached in $G; delete a file there to fetch it again.
set -e
: "${ROOT:?run this with: CITY=berlin npm run bake}"; cd "$ROOT"; B=tools/bake; C=cities/berlin; X=$C/bake
mkdir -p "$G/osm" "$G/overture" "$G/ras" "$G/misc" "$OUT" "$ROOT/data"
V=$ROOT/.geo/venv-world
[ -x "$V/bin/python" ] || { uv venv -q --python 3.12 "$V"; uv pip install -q --python "$V/bin/python" -r $B/requirements.txt; }
PY=$V/bin/python
cfg() { "$PY" -c "import json,sys; v=json.load(open('$C/bake.json')).get(sys.argv[1]); print('\n'.join(v) if isinstance(v,list) else (v or ''))" "$1"; }
get() { [ -s "$2" ] || { echo "downloading $1"; curl -fSL --retry 3 -A "living-berlin-bake/0.1" -o "$2.part" "$1" && mv "$2.part" "$2"; }; }
# Geofabrik resets connections from some networks; BBBike's Berlin extract covers the same frame
get "$(cfg osm)" "$G/osm/region.osm.pbf"
i=0; cfg gtfs | while read -r u; do [ -n "$u" ] || continue; get "$u" "$G/misc/gtfs_$i.zip" || echo "could not fetch $u; its lines will be missing"; i=$((i + 1)); done
# Overture is public: unset AWS keys so DuckDB reads the bucket anonymously
[ -s "$G/overture/water.parquet" ] || env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN "$PY" $B/fetch_overture.py "$G/overture"
[ -s "$G/osm/layers.pkl" ] || "$PY" $B/osm_extract.py "$G/osm/region.osm.pbf" "$G/osm/layers.pkl"
[ -s "$G/ras/dtm10f.npy" ] || "$PY" $B/fill_dtm.py "$G/ras"
# Berlin's own data
LM=${LANDMARKS3D:-$ROOT/../web/src/assets/landmarks3d.bin.gz}
if [ -s "$LM" ]; then "$PY" $X/landmarks.py "$LM" "$G"; else echo "landmarks: $LM not found, baking without the curated models"; rm -f "$G/landmarks.pkl" "$G/labels.json"; fi
"$PY" $X/lod2.py "$G" "${LOD2_AREA:-core}"
"$PY" $X/trees.py "$G"
"$PY" $X/meshes.py "$G"
"$PY" $B/bake.py "$G" "$OUT"
"$PY" $B/shore.py "$G" "$OUT"
"$PY" $B/shapes.py "$G" "$OUT"
"$PY" $B/codec.py "$OUT"
echo "berlin baked into $OUT"
