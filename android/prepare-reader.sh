#!/usr/bin/env bash
set -euo pipefail
android=$(cd "$(dirname "$0")" && pwd)
cache=${NSH_CACHE:-"$android/build/sdk"}
mkdir -p "$cache" "$android/build"
archive="$cache/nsh-embed-android.zip"
if [[ ! -f "$archive" ]]; then
  curl --fail --location --retry 3 https://github.com/longbridge/nsh/releases/download/v0.8.1/nsh-embed-android.zip -o "$archive.tmp"
  mv "$archive.tmp" "$archive"
fi
echo "f507c3695f00cbfbdecf0341a8e6212648d0097722378b37841d59dfcf40e93e  $archive" | shasum -a 256 --check --status
unzip -p "$archive" nsh-embed-android/nsh.aar > "$android/build/nsh.aar"
"${NSH_BIN:-nsh}" build "$android/../apps/android" --release --out "$android/app/build/generated/assets/nsh"
