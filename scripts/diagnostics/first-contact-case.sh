#!/usr/bin/env bash
set -euo pipefail
umask 077
version=$1
case "$version" in
  26.4.1) build=23E254a ;;
  26.5) build=23F77 ;;
  *) exit 2 ;;
esac
runtime=$(xcrun simctl list runtimes -j | jq -er --arg v "$version" --arg b "$build" '[.runtimes[] | select(.isAvailable and .version == $v and .buildversion == $b and (.identifier | contains(".iOS-")))] | if length == 1 then .[0].identifier else error("Expected pinned iOS runtime not available") end')
case_dir=$(mktemp -d "$RUNNER_TEMP/contact-XXXXXXXX")
sim=$(xcrun simctl create 'Collect first contact' com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro "$runtime")
observer=''
cleanup() {
  if [[ -n $observer ]]; then kill "$observer" 2>/dev/null || true; fi
  xcrun simctl delete "$sim" || true
}
trap cleanup EXIT
initial=$(xcrun simctl list devices -j | jq -er --arg id "$sim" '[.devices[][] | select(.udid == $id)][0].state')
[[ $initial == Shutdown ]]
printf '\n### iPhone 17 Pro / iOS %s (%s), new %s device\n' "$version" "$build" "$initial" | tee -a "$GITHUB_STEP_SUMMARY"
xcrun simctl bootstatus "$sim" -b > "$case_dir/boot.log" 2>&1
# Passive capture. No touch, warmup gesture, launch or retry before the unit-host → UI handoff.
predicate='(process == "backboardd" AND category == "TouchEvents") OR process == "testmanagerd"'
xcrun simctl spawn "$sim" log stream --style ndjson --level debug --predicate "$predicate" > "$case_dir/hid.log" 2> "$case_dir/observer.log" &
observer=$!
kill -0 "$observer"
status=0
xcodebuild -project "$GITHUB_WORKSPACE/source/mobile/Collect.xcodeproj" -scheme Collect \
  -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$RUNNER_TEMP/first-contact-dd" -parallel-testing-enabled NO \
  -only-testing:CollectTests -only-testing:CollectUITests/CollectUITests/testAddSubscriptionIntoFolder \
  -resultBundlePath "$case_dir/result.xcresult" ARCHS=arm64 CODE_SIGN_IDENTITY=- COLLECT_API_URL=http://127.0.0.1:9 test-without-building \
  > "$case_dir/test.log" 2>&1 || status=$?
kill "$observer" 2>/dev/null || true
wait "$observer" || true
observer=''
# A completed test may outlast the live log stream. Use the independent persisted
# record as corroboration when available; never merge streams (duplicate events).
xcrun simctl spawn "$sim" log show --last 40m --style ndjson --info --debug --predicate "$predicate" \
  > "$case_dir/hid-persisted.log" 2> "$case_dir/persisted-errors.log" || true
printf 'xcodebuild exit: %s\n' "$status" | tee -a "$GITHUB_STEP_SUMMARY"
# Keep every raw log, xcresult and attachment on this runner. Verify the *tested* device, not just the request.
xcrun xcresulttool get test-results summary --path "$case_dir/result.xcresult" > "$case_dir/summary.json"
jq -e --arg id "$sim" --arg v "$version" --arg build "$build" '.devicesAndConfigurations | length == 1 and (.[0].device | .deviceId == $id and .modelName == "iPhone 17 Pro" and .osVersion == $v and .osBuildNumber == $build)' "$case_dir/summary.json" > /dev/null
if [[ $status == 0 ]]; then
  if xcrun xcresulttool export diagnostics --path "$case_dir/result.xcresult" --output-path "$case_dir/export" > "$case_dir/export.log" 2>&1; then
    python3 -I - "$case_dir/export" <<'PY' | tee -a "$GITHUB_STEP_SUMMARY"
from pathlib import Path
import sys
root = Path(sys.argv[1])
print('Successful XCResult diagnostic files / simulator system archives:', sum(p.is_file() for p in root.rglob('*')), '/', sum(1 for p in root.rglob('system.logarchive')))
PY
  else
    printf 'Successful XCResult diagnostic export unavailable\n' | tee -a "$GITHUB_STEP_SUMMARY"
  fi
fi
python3 -I "$GITHUB_WORKSPACE/diagnostic/scripts/diagnostics/first-contact-summary.py" "$case_dir" | tee -a "$GITHUB_STEP_SUMMARY"
case "$status" in
  0) ;;
  65) jq -e '.failedTests == 1' "$case_dir/summary.json" > /dev/null ;;
  *) exit "$status" ;;
esac
