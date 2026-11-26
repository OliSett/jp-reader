#!/bin/bash
# Double-click on the Mac: turns ./extension into an Xcode project for iPhone (and Mac) Safari, then opens it.
set -e
cd "$(dirname "$0")"
ID_FILE="$HOME/.jp-reader-bundle-id"
if [ -f "$ID_FILE" ]; then ID="$(cat "$ID_FILE")"; fi
if [ -z "$ID" ]; then
  echo "Bundle ID for the app (e.g. com.olisett.jpreader) — reuse the same one every time:"
  read -r ID
  echo "$ID" > "$ID_FILE"
fi
echo "Bundle ID: $ID   (to change it: delete $ID_FILE)"
rm -rf "JP Reader"
if xcrun --find safari-web-extension-packager >/dev/null 2>&1; then
  xcrun safari-web-extension-packager ./extension --project-location . --app-name "JP Reader" --bundle-identifier "$ID" --swift --ios-only --copy-resources --no-open --force
else
  xcrun safari-web-extension-converter ./extension --project-location . --app-name "JP Reader" --bundle-identifier "$ID" --swift --ios-only --copy-resources --no-open --force
fi
PBX="$(find "JP Reader" -name project.pbxproj | head -1)"
# Xcode sometimes derives its own IDs: force the app and its extension to ours
perl -0pi -e "s/PRODUCT_BUNDLE_IDENTIFIER = [^;]*Extension;/PRODUCT_BUNDLE_IDENTIFIER = $ID.Extension;/g; s/PRODUCT_BUNDLE_IDENTIFIER = (?![^;]*Extension;)[^;]*;/PRODUCT_BUNDLE_IDENTIFIER = $ID;/g" "$PBX"
open "$(find "JP Reader" -maxdepth 2 -name '*.xcodeproj' | head -1)"
echo "Done. In Xcode: pick your iPhone at the top, set your Team under Signing for both targets, press ▶."
