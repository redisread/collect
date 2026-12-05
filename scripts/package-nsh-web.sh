#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=${1:?Usage: package-nsh-web.sh OUTPUT_DIRECTORY}
mkdir -p "$out"
out=$(cd "$out" && pwd)
(cd "$root/apps/client" && "${NSH_BIN:-nsh}" package --target web --out "$out")
node "$root/scripts/prepare-nsh-pwa.mjs" "$out/Collect"
