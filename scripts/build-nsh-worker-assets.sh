#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
assets="$root/frontend/dist/client"
[[ -f "$root/frontend/dist/server/wrangler.json" && -d "$assets" ]] || {
  printf 'Build the frontend Worker before preparing its assets.\n' >&2
  exit 1
}
work=$(mktemp -d "$root/frontend/dist/.nsh-build.XXXXXXXX")
cleanup() {
  if [[ -d "$work/astro-client" && ! -d "$assets" ]]; then mv "$work/astro-client" "$assets"; fi
  rm -rf "$work"
}
trap cleanup EXIT

# The release archives include an nsh/ directory. Verify each archive against
# the published 0.8.1 digest before extracting the tool or its Web component.
fetch_archive() {
  local name=$1 digest=$2 archive="$work/$1.tar.gz"
  curl --fail --silent --show-error --location --retry 2 \
    "https://github.com/longbridge/nsh/releases/download/v0.8.1/$name.tar.gz" -o "$archive"
  node -e 'const fs = require("node:fs"), crypto = require("node:crypto");
    const sha = crypto.createHash("sha256");
    fs.createReadStream(process.argv[1]).on("data", chunk => sha.update(chunk)).on("end", () => {
      if (sha.digest("hex") !== process.argv[2]) throw new Error("NSH archive checksum mismatch");
    });' "$archive" "$digest"
  tar -xzf "$archive" -C "$work"
}

bin=${NSH_BIN:-}
if [[ -z "$bin" ]]; then
  case "$(uname -s)/$(uname -m)" in
    Linux/x86_64) platform=linux-x86_64; digest=3c75ac3c33a3e1b589a920e7c13899b412e403387e4882f9ebca5d73a144b076 ;;
    Linux/aarch64) platform=linux-arm64; digest=abce29ca4316c14785978327860d378a9e44701bb3c91d1468073841166ba63e ;;
    Darwin/arm64) platform=macos-arm64; digest=9ecbf28fb7ecca8793c07adda622df5aaed51bf16bdd148c98738750f2f12c55 ;;
    Darwin/x86_64) platform=macos-x86_64; digest=a33ea6be3e9bfbdc15506d17cd7502d9b95a8c6df77be1808e84311c09f59b6d ;;
    *) printf 'Set NSH_BIN to an NSH 0.8.1 executable on this platform.\n' >&2; exit 1 ;;
  esac
  fetch_archive "nsh-$platform" "$digest"
  fetch_archive nsh-web c55c660bd0125bbfd803cba9522c5d93f3299e77c93fd749fce2b672dcdc94d5
  bin="$work/nsh/bin/nsh"
else
  bin=$(command -v "$bin") || { printf 'NSH_BIN must identify an executable.\n' >&2; exit 1; }
  bin=$(cd "$(dirname "$bin")" && pwd)/$(basename "$bin")
fi
version=$("$bin" --version)
[[ "$version" == 'nsh 0.8.1 ('* ]] || { printf 'Expected NSH 0.8.1, found %s\n' "$version" >&2; exit 1; }
NSH_BIN="$bin" bash "$root/scripts/package-nsh-web.sh" "$work/package"
candidate="$work/package/Collect"
for name in index.html login.html register.html settings.html translations.html sw.js manifest.webmanifest; do
  [[ -s "$candidate/$name" ]] || { printf 'Missing NSH asset %s\n' "$name" >&2; exit 1; }
done
cp "$assets/_headers" "$assets/.assetsignore" "$candidate/"
mv "$assets" "$work/astro-client"
mv "$candidate" "$assets"
