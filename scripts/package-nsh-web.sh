#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:?Usage: package-nsh-web.sh OUTPUT_DIRECTORY}
mkdir -p "$out"
out=$(cd "$out" && pwd)
(cd "$root/apps/client" && "${NSH_BIN:-nsh}" package --target web --out "$out")
node "$root/scripts/prepare-nsh-pwa.mjs" "$out/Collect"
# A prepared package may add cache rules for its fingerprinted assets.
if [[ ! -f "$out/Collect/_headers" ]]; then cp "$root/frontend/public/_headers" "$out/Collect/"; fi
cp "$root/frontend/public/.assetsignore" "$out/Collect/"
