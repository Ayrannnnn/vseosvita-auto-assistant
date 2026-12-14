#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build/results
device=$(xcrun simctl list devices available -j | python3 -c 'import json,sys; print(next(d["udid"] for k,v in json.load(sys.stdin)["devices"].items() if "iOS" in k for d in v if d["name"].startswith("iPhone")))')
xcrun simctl bootstatus "$device" -b
app=DerivedData/Build/Products/Debug-iphonesimulator/Nota.app
test -f "$app/PlugIns/NotaSafari.appex/reader.js"
xcrun simctl install "$device" "$app"
xcrun simctl launch "$device" ua.ayrannnnn.nota -fixture || {
  sleep 10
  xcrun simctl launch "$device" ua.ayrannnnn.nota -fixture
}
sleep 4
xcrun simctl io "$device" screenshot build/results/Nota.png
ditto -c -k --keepParent "$app" build/results/Nota-simulator.zip
if [ -d UITests ]; then
  xcodebuild test -project Nota.xcodeproj -scheme Nota -derivedDataPath DerivedData -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO -resultBundlePath build/results/Tests.xcresult
fi
