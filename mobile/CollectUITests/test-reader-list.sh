#!/usr/bin/env bash
# Run against a fresh, booted iPhone simulator with workspace dependencies and the iPhone bundle prepared.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
sim=${1:?supply a fresh simulator UDID}
port=${PORT:-18769}
fixture=$(mktemp -d)
printf 'Fixture and results: %s\n' "$fixture"
cd "$fixture"
wrangler="$root/frontend/node_modules/.bin/wrangler"
node --input-type=module - "$root" <<'JS'
import {writeFileSync} from 'node:fs'; import {randomUUID} from 'node:crypto';
const root=process.argv[2];
writeFileSync('worker.ts', 'import {createApiApp} from '+JSON.stringify(root+'/api/src/app.ts')+'; export default {fetch:createApiApp().fetch};');
writeFileSync('wrangler.json',JSON.stringify({name:'collect-list-fixture',main:'worker.ts',compatibility_date:'2026-08-30',compatibility_flags:['nodejs_compat'],vars:{BETTER_AUTH_SECRET:randomUUID()+randomUUID()},d1_databases:[{binding:'DB',database_name:'list',database_id:randomUUID(),migrations_dir:root+'/api/drizzle/migrations'}],kv_namespaces:[{binding:'COLLECT_KV',id:randomUUID().replaceAll('-','')}],r2_buckets:[{binding:'COLLECT_R2',bucket_name:'list-avatar-fixture'}]}));
JS
"$wrangler" d1 migrations apply DB --local > migrations.log
"$wrangler" dev --local --ip 127.0.0.1 --port "$port" > worker.log 2>&1 & worker=$!
trap 'kill "$worker" 2>/dev/null || true' EXIT
origin="http://127.0.0.1:$port"
curl --fail --silent --retry-connrefused --retry 20 --retry-delay 1 "$origin/api/health" >/dev/null
email="list-$(uuidgen | tr A-Z a-z)@example.test"
curl --fail --silent -H 'Content-Type: application/json' -H "Origin: $origin" --data "{\"email\":\"$email\",\"password\":\"local-reader-fixture\",\"name\":\"List reader\"}" "$origin/api/auth/sign-up/email" >/dev/null
"$wrangler" d1 execute DB --local --command "INSERT INTO feeds(id,user_id,title,url,feed_url) SELECT 'feed',id,'Position feed','https://example.test','https://example.test/rss' FROM user WHERE email='$email'; WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<64) INSERT INTO articles(id,user_id,feed_id,title,url,content,is_extracted,published_at) SELECT printf('row-%03d',i),(SELECT id FROM user WHERE email='$email'),'feed',printf('Position %03d',i),'https://example.test/'||i,'<p>Position fixture</p>',1,strftime('%Y-%m-%dT%H:%M:%SZ','now','-'||i||' minutes') FROM seq;" > seed.log
# Deliberately rectangular: the editor must produce a square PNG accepted by the avatar endpoint.
python3 -I - <<'PYPNG'
import struct,zlib
from pathlib import Path
def chunk(tag,data): return struct.pack('!I',len(data))+tag+data+struct.pack('!I',zlib.crc32(tag+data))
row=b'\0'+b'\xff\x20\x10'*150+b'\x10\x20\xff'*150
Path('crop-fixture.png').write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!2I5B',300,150,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(row*150))+chunk(b'IEND',b''))
PYPNG
xcrun simctl addmedia "$sim" "$fixture/crop-fixture.png"
TEST_RUNNER_COLLECT_LIST_EMAIL="$email" xcodebuild -project "$root/mobile/Collect.xcodeproj" -scheme Collect -destination "platform=iOS Simulator,id=$sim" -parallel-testing-enabled NO -derivedDataPath "${COLLECT_DERIVED_DATA:-$fixture/build}" -resultBundlePath "$fixture/List.xcresult" CODE_SIGN_IDENTITY=- COLLECT_API_URL="$origin" -only-testing:CollectUITests/CollectUITests/testOffscreenListSurvivesDetailAndSettings -only-testing:CollectUITests/CollectUITests/testAvatarPickerCancelSaveAndRemove -only-testing:CollectUITests/CollectUITests/testShiftedAnchorSurvivesCatalogReorderingInSettings test
