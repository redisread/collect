#!/usr/bin/env bash
set -euo pipefail
umask 077
mode=$1
case $2 in
  base) sha=5b6e08ffdd5fc8af95a0b3f77951df5a4a881553 ;;
  candidate) sha=d9740913fd2d237604d43dc1e18b1d73c2f08d2c ;;
  *) exit 2 ;;
esac
source_dir="$GITHUB_WORKSPACE/$2"
[[ $(git -C "$source_dir" rev-parse HEAD) == "$sha" ]]
ui='CollectUITests/CollectUITests/testAddSubscriptionIntoFolder'
case "$mode" in
  fresh-ui) selections=("-only-testing:$ui") ;;
  after-unit-host) selections=(-only-testing:CollectTests "-only-testing:$ui") ;;
  *) exit 2 ;;
esac
case_dir=$(mktemp -d "$RUNNER_TEMP/case-XXXXXXXX")
NSH_CACHE="$RUNNER_TEMP/compact-nsh-sdk" bash "$source_dir/mobile/scripts/prepare-nsh.sh"
sim=$(xcrun simctl create "Collect diag $2" com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro "$DIAG_RUNTIME")
trap 'xcrun simctl delete "$sim" || true' EXIT
state() { xcrun simctl list devices -j | jq -er --arg id "$sim" '[.devices[][] | select(.udid == $id)][0].state'; }
initial=$(state)
[[ $initial == Shutdown ]]
printf '\n### %s / `%s`\n\nSHA `%s`, iPhone 17 Pro, simulator %s before xcodebuild.\n' "$mode" "$2" "$sha" "$initial" | tee -a "$GITHUB_STEP_SUMMARY"
# One Xcode invocation so the second condition includes the unit host to UI runner handoff.
# Keep the full log, result and any UI fixture attachments on the ephemeral runner only.
status=0
xcodebuild -project "$source_dir/mobile/Collect.xcodeproj" -scheme Collect \
  -destination "platform=iOS Simulator,id=$sim" -parallel-testing-enabled NO \
  -derivedDataPath "$case_dir/dd" -resultBundlePath "$case_dir/result.xcresult" \
  "${selections[@]}" CODE_SIGN_IDENTITY=- COLLECT_API_URL=http://127.0.0.1:9 test \
  > "$case_dir/test.log" 2>&1 || status=$?
printf 'xcodebuild exit: %s; final simulator state: %s\n' "$status" "$(state)" | tee -a "$GITHUB_STEP_SUMMARY"
python3 -I "$GITHUB_WORKSPACE/diagnostic/scripts/diagnostics/compact-ios-summary.py" "$case_dir" "$mode" | tee -a "$GITHUB_STEP_SUMMARY"
exit "$status"
