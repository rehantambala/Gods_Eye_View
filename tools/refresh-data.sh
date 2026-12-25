#!/bin/sh
# Rebuilds the embedded satellite catalogue from the public CelesTrak mirrors on GitHub.
# Run before a deployment: orbital elements age, and positions drift noticeably after about two weeks.
#   sh tools/refresh-data.sh
# Needs git and Python 3. OpenFlights data are fetched too, so the aviation pack is rebuilt from the same run.
set -e
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
git clone -q --depth 1 https://github.com/astrion-tech/celestrak-mirror "$WORK/a"
git clone -q --depth 1 https://github.com/caelo-works/tle-mirror "$WORK/c"
git clone -q --depth 1 https://github.com/jpatokal/openflights "$WORK/of"
T="$WORK/tle"; mkdir -p "$T"
for f in active galileo glo-ops gps-ops iridium-NEXT planet visual; do cp "$WORK/c/tle/$f.tle" "$T/c-$f.tle"; done
for f in geo military oneweb resource science starlink stations weather; do
  if [ -f "$WORK/a/tle/$f.tle" ]; then cp "$WORK/a/tle/$f.tle" "$T/$f.tle"; elif [ -f "$WORK/c/tle/$f.tle" ]; then cp "$WORK/c/tle/$f.tle" "$T/$f.tle"; fi
done
cp "$WORK/a/satcat/satcat.csv" "$T/satcat.csv"
cp "$WORK/a/LAST_REFRESH" "$T/updated.txt"
python3 tools/build-data.py "$T" "$WORK/of/data" src/data/packs
echo "Packs rebuilt. Run npm run build (and npm run build:artifact) to embed them."
