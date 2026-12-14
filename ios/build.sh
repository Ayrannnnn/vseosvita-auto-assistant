#!/bin/bash
set -eu
cd "$(dirname "$0")"
mkdir -p ../android/build/assets build
(cd ../android && node bundle.cjs)
cp ../android/build/assets/reader.js Web/
xcodegen generate
xcodebuild -project Nota.xcodeproj -scheme Nota -destination 'generic/platform=iOS Simulator' -configuration Debug -derivedDataPath DerivedData build

