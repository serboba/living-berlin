#!/bin/sh
# Build the city's tiles from public sources:  npm run bake   (CITY picks the place; berlin when unset)
# A city with its own recipe (cities/<CITY>/bake.sh) is built by that. Any other is built from worldwide data:
# OpenStreetMap, Overture Maps and open elevation tiles. See docs/NEW_CITY.md.
set -e
cd "$(dirname "$0")/.."; ROOT=$(pwd); . tools/city.sh
OUT=$ROOT/$TILES; case "$TILES" in /*) OUT=$TILES;; esac
G=$ROOT/.geo; [ "$CITY" = boston ] || G=$ROOT/.geo/$CITY
have=$(tiles_city); [ -z "$have" ] || [ "$have" = "$CITY" ] || { echo "$TILES holds tiles for $have. Move them, or set TILES_DIR to another folder, before baking $CITY."; exit 1; }
export CITY ROOT G OUT PYTHONPATH="$ROOT/tools/bake${PYTHONPATH:+:$PYTHONPATH}"
if [ -f "$CITY_DIR/bake.sh" ]; then exec sh "$CITY_DIR/bake.sh"; fi
exec sh tools/bake/world.sh
