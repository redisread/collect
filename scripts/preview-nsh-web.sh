#!/usr/bin/env bash
set -euo pipefail

# Preview a packaged NSH site with the same Worker that handles the deployed API.
root=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# != 1 || ! -f "$1/index.html" ]]; then
  printf 'Usage: %s <NSH package directory containing index.html>\n' "$0" >&2
  exit 2
fi
assets=$(cd "$1" && pwd)
port=${PORT:-8437}
preview="$root/.wrangler/nsh-preview"
state_dir="$preview/state"
mkdir -p "$preview"
cd "$root"
node --input-type=module - "$preview/.env" <<'JS'
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const variables = [
  `BETTER_AUTH_SECRET=${randomBytes(32).toString('hex')}`,
  `AI_KEYS_ENCRYPTION_SECRET=${randomBytes(32).toString('base64')}`,
  'RESEND_API_KEY=local-preview-only',
];
try {
  writeFileSync(process.argv[2], variables.join('\n') + '\n', { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
JS
corepack pnpm --filter frontend build:astro
cd "$root/frontend"
config=dist/server/wrangler.json
corepack pnpm exec wrangler d1 migrations apply DB --local --config "$config" --persist-to "$state_dir"
exec corepack pnpm exec wrangler dev --local --ip 127.0.0.1 --port "$port" \
  --config "$config" --assets "$assets" --persist-to "$state_dir" \
  --env-file "$preview/.env" --var "FRONTEND_URL:http://127.0.0.1:$port"
