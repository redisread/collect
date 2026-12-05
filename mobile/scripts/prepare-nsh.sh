#!/usr/bin/env bash
set -euo pipefail
mobile=$(cd "$(dirname "$0")/.." && pwd)
cache=${NSH_CACHE:-"$mobile/build/nsh-sdk"}
mkdir -p "$cache" "$mobile/build"
base=https://github.com/longbridge/nsh/releases/download/v0.8.1
fetch() {
  local file=$1 digest=$2
  if [[ ! -f "$cache/$file" ]]; then
    curl --fail --location --retry 3 "$base/$file" -o "$cache/$file.tmp"
    mv "$cache/$file.tmp" "$cache/$file"
  fi
  echo "$digest  $cache/$file" | shasum -a 256 --check --status
}
fetch nsh-macos-arm64.tar.gz 9ecbf28fb7ecca8793c07adda622df5aaed51bf16bdd148c98738750f2f12c55
fetch nsh-embed-ios.zip c47a5af5240faca31dd94ddfb9c000bd3f7bdedd1152f32fb4109225c3ab0744
tar -xzf "$cache/nsh-macos-arm64.tar.gz" -C "$mobile/build"
unzip -oq "$cache/nsh-embed-ios.zip" 'nsh-embed-ios/NativeShell.xcframework/*' -d "$mobile/build"
"$mobile/build/nsh/bin/nsh" build "$mobile/../apps/iphone" --release --out "$mobile/build/ReaderBundle"
