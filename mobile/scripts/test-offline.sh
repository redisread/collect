#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
simulator=${1:?Pass a dedicated, freshly created iPhone simulator UDID}
fixture=$(mktemp -d)
wrangler="$root/frontend/node_modules/.bin/wrangler"
worker_pid=""
relay_pid=""
cleanup() {
  [[ -z "$relay_pid" ]] || kill "$relay_pid" 2>/dev/null || true
  [[ -z "$worker_pid" ]] || kill "$worker_pid" 2>/dev/null || true
}
trap cleanup EXIT
echo "Fixture logs and test evidence: $fixture"
cd "$fixture"
node --input-type=module - "$root" <<'JS'
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const root=process.argv[2];
writeFileSync('worker.ts', 'import {createApiApp} from '+JSON.stringify(root+'/api/src/app.ts')+'; export default {fetch:createApiApp().fetch};');
writeFileSync('wrangler.json',JSON.stringify({
 name:'collect-ios-simulator',main:'worker.ts',compatibility_date:'2026-08-30',compatibility_flags:['nodejs_compat'],
 vars:{BETTER_AUTH_SECRET:randomUUID()+randomUUID()},
 d1_databases:[{binding:'DB',database_name:'fixture',database_id:randomUUID(),migrations_dir:root+'/api/drizzle/migrations'}],
 kv_namespaces:[{binding:'COLLECT_KV',id:randomUUID().replaceAll('-','')}]
}));
JS
"$wrangler" d1 migrations apply DB --local > migrations.log
"$wrangler" dev --local --ip 127.0.0.1 --port 18683 > worker.log 2>&1 &
worker_pid=$!
for _ in {1..60}; do
  if curl -s -o /dev/null http://127.0.0.1:18683/; then break; fi
  kill -0 "$worker_pid"
  sleep 1
done
curl -s -o /dev/null http://127.0.0.1:18683/
# Trust only the disposable fixture CA inside the specified test simulator.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Collect Simulator Fixture CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -keyout ca.key -out ca.pem 2> tls.log
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout image.key -out image.csr 2>> tls.log
echo 'subjectAltName=IP:127.0.0.1,DNS:localhost' > image.ext
echo 'extendedKeyUsage=serverAuth' >> image.ext
openssl x509 -req -in image.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile image.ext -out image.pem 2>> tls.log
rm ca.key
xcrun simctl keychain "$simulator" add-root-cert ca.pem
node "$root/mobile/scripts/offline-fixture.mjs" "$fixture" "$wrangler" "$simulator" > relay.log 2>&1 &
relay_pid=$!
for _ in {1..60}; do
  if curl -fsS -o /dev/null http://127.0.0.1:18685/fixture; then break; fi
  kill -0 "$relay_pid"
  sleep 1
done
curl -fsS -o /dev/null http://127.0.0.1:18685/fixture
TEST_RUNNER_COLLECT_OFFLINE_FIXTURE=1 xcodebuild -project "$root/mobile/Collect.xcodeproj" -scheme Collect \
  -destination "platform=iOS Simulator,id=$simulator" -derivedDataPath "${COLLECT_DERIVED_DATA:-$fixture/build}" \
  -resultBundlePath "$fixture/Offline.xcresult" -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- \
  COLLECT_API_URL=http://127.0.0.1:18684 -only-testing:CollectUITests/CollectUITests/testOfflineRoundTrip test
xcrun xcresulttool get test-results summary --path "$fixture/Offline.xcresult" |
  python3 -c 'import json,sys; s=json.load(sys.stdin); sys.exit(0 if s["passedTests"] == 1 and s["skippedTests"] == 0 else 1)'
