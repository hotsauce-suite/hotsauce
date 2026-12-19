#!/usr/bin/env bash
# Builds <Name>.app (universal, macOS 14+; the name from Brand.swift, "Hotsauce"), signs it, and
# packages it for the server's /downloads/: <Name>.dmg (the app and an Applications link) and
# <Name>.zip. The bundle id stays dev.hotsauce.dictate: macOS keys the Microphone and
# Accessibility permissions to it and the signature, not to the name.
# Signs with, in order: a "Developer ID Application" identity (hardened runtime, timestamp);
# "Hotsauce Release Signing" from scripts/create-release-signing.sh (the self-signed identity
# GitHub's Mac app workflow signs with too, so hand builds and GitHub builds keep permissions);
# "Hotsauce Local Code Signing" from scripts/create-signing-identity.sh (an older self-signed
# identity, on one Mac only); else ad hoc.
# GitHub builds one with every Hotsauce release (.github/workflows/mac-app.yml), passing
# BUILD_NUMBER, SOURCE_HASH (the apps/dictate-mac tree) and SAME_APP_SINCE (the first build with
# that tree), which go into mac-app.json so installed apps aren't told to update for a new number.
# With a Developer ID it also notarizes with Apple and staples the tickets, so the download opens
# without a Gatekeeper warning. That needs a notarytool keychain profile (default "mac-notary",
# override with NOTARY_PROFILE), saved once with
#   xcrun notarytool store-credentials mac-notary --apple-id <id> --team-id <team>
# which keeps the app-specific password in the login keychain; this script never sees it.
# The disk image window (background, icon spots) comes from Resources/dmg/ via dmgbuild, run with
# uvx; without uv it falls back to a plain window.
#
#   apps/dictate-mac/scripts/build-app.sh   → build/Hotsauce.app, release/Hotsauce.{dmg,zip}, release/mac-app.json
set -euo pipefail
cd "$(dirname "$0")/.."

# The Mac app takes the Hotsauce release it is built from, unless VERSION says otherwise.
VERSION="${VERSION:-$(tr -d '[:space:]' < ../../HOTSAUCE_VERSION 2>/dev/null || echo 0.0.0)}"
# The next build number: one above the newest mac-app-<build> release, so servers take this build.
next_build() {
  local n
  n="$(gh api repos/hotsauce-suite/hotsauce/git/matching-refs/tags/mac-app- \
    --jq '[.[].ref | capture("mac-app-(?<n>[0-9]+)$").n | tonumber] | max // 0' 2>/dev/null)" || n=""
  [[ "$n" =~ ^[0-9]+$ ]] && echo $((n + 1))
}
BUILD_NUMBER="${BUILD_NUMBER:-$(next_build || true)}"
[[ "${BUILD_NUMBER:-}" =~ ^[0-9]+$ ]] || { echo "Set BUILD_NUMBER to one above the newest mac-app-<build> release (gh wasn't able to look it up)." >&2; exit 1; }
APP_EDITION="${APP_EDITION:-full}"
if [[ "$APP_EDITION" == "voice" ]]; then
  APP_NAME="Hotsauce Voice"
  ARTIFACT_BASE="HotsauceVoice"
  BUNDLE_ID="dev.hotsauce.voice"
  URL_SCHEME="hearth-voice"
  ALT_SCHEME="hotsauce-voice"
  DICTATE_SCHEME="hearth-voice-dictate"
else
  APP_NAME="Hotsauce"
  ARTIFACT_BASE="Hotsauce"
  BUNDLE_ID="dev.hotsauce.dictate"
  URL_SCHEME="hearth"
  ALT_SCHEME="hotsauce"
  DICTATE_SCHEME="hearth-dictate"
fi
APP="build/${APP_NAME}.app"
DMG="release/${ARTIFACT_BASE}.dmg"
ZIP="release/${ARTIFACT_BASE}.zip"

if [[ "${SKIP_SWIFT_BUILD:-0}" != "1" ]]; then
  swift build -c release --arch arm64 --arch x86_64
fi
BIN="$(swift build -c release --arch arm64 --arch x86_64 --show-bin-path)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" release
cp "$BIN/HotsauceDictate" "$APP/Contents/MacOS/${APP_NAME}"
if [[ "$APP_EDITION" == "voice" ]]; then
  ICONSET="build/VoiceIcon.iconset"
  rm -rf "$ICONSET"
  mkdir -p "$ICONSET"
  for px in 16 32 128 256 512; do
    sips -z "$px" "$px" Resources/VoiceIcon-1024.png --out "$ICONSET/icon_${px}x${px}.png" >/dev/null
    px2=$((px * 2))
    sips -z "$px2" "$px2" Resources/VoiceIcon-1024.png --out "$ICONSET/icon_${px}x${px}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
  rm -rf "$ICONSET"
else
  cp Resources/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
fi
cp Resources/ThirdPartyNotices.txt "$APP/Contents/Resources/ThirdPartyNotices.txt"

if [[ "$APP_EDITION" == "voice" ]]; then
  MIC_DESC="${APP_NAME} listens while you hold the dictation key, and sends that audio to be written up; meetings you record use it too."
  CAM_DESC="When you dictate with a webcam whose microphone stays asleep until its camera is on, ${APP_NAME} turns that camera on just for the dictation. Nothing the camera sees is shown, kept or sent."
  EXTRA_PLIST='  <key>HotsauceEdition</key><string>voice</string>'
else
  MIC_DESC="${APP_NAME} listens while you hold the dictation key, and sends that audio to be written up; meetings and clips you record use it too."
  CAM_DESC="${APP_NAME} uses the camera when you record a clip with your camera on. When you dictate with a webcam whose microphone stays asleep until its camera is on, it turns that camera on just for the dictation. Nothing the camera sees is shown, kept or sent."
  EXTRA_PLIST="  <key>NSLocationUsageDescription</key><string>${APP_NAME} shows the weather where you are on Today. Your position is rounded to about a kilometre and used only to look up the weather.</string>
  <key>NSLocationWhenInUseUsageDescription</key><string>${APP_NAME} shows the weather where you are on Today. Your position is rounded to about a kilometre and used only to look up the weather.</string>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>PDF document</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key><array><string>com.adobe.pdf</string></array>
    </dict>
    <dict>
      <key>CFBundleTypeName</key><string>File</string>
      <key>CFBundleTypeRole</key><string>Viewer</string>
      <key>LSHandlerRank</key><string>None</string>
      <key>LSItemContentTypes</key><array><string>public.data</string></array>
    </dict>
  </array>"
fi

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleExecutable</key><string>${APP_NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${BUILD_NUMBER}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Hotsauce contributors</string>
  <key>NSMicrophoneUsageDescription</key><string>${MIC_DESC}</string>
  <key>NSAudioCaptureUsageDescription</key><string>${APP_NAME} records the other side of a call (Zoom, Slack, FaceTime or any app) when you take meeting notes with “Any app on this Mac”.</string>
  <key>NSSpeechRecognitionUsageDescription</key><string>With no connection to your workspace, ${APP_NAME} writes up what you dictate with this Mac’s own speech recognition. The audio stays on this Mac.</string>
  <key>NSCameraUsageDescription</key><string>${CAM_DESC}</string>
${EXTRA_PLIST}
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>${BUNDLE_ID}</string>
      <key>CFBundleURLSchemes</key><array><string>${DICTATE_SCHEME}</string><string>${URL_SCHEME}</string><string>${ALT_SCHEME}</string></array>
    </dict>
  </array>
</dict>
</plist>
PLIST
printf 'APPL????' > "$APP/Contents/PkgInfo"

IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)"
RELEASE_ID="Hotsauce Release Signing"
INTERNAL="Hotsauce Local Code Signing"
if grep -q "\"$RELEASE_ID\"" <<<"$(security find-identity -p codesigning 2>/dev/null)"; then
  INTERNAL="$RELEASE_ID"
fi
SIGNER="-"
if [[ -n "$IDENTITY" ]]; then
  echo "Signing with $IDENTITY (hardened runtime)"
  SIGNER="$IDENTITY"
  codesign --force --deep --options runtime --timestamp \
    --entitlements Resources/HotsauceDictate.entitlements -s "$IDENTITY" "$APP"
elif grep -q "\"$INTERNAL\"" <<<"$(security find-identity -p codesigning 2>/dev/null)"; then
  echo "Signing with $INTERNAL (self-signed, stable across builds)"
  SIGNER="$INTERNAL"
  codesign --force --deep --options runtime \
    --entitlements Resources/HotsauceDictate.entitlements -s "$INTERNAL" "$APP"
else
  echo "No signing identity: signing ad hoc (run scripts/create-signing-identity.sh once to keep permissions across updates)"
  codesign --force --deep -s - "$APP"
fi
codesign --verify --deep --strict "$APP"

NOTARY_PROFILE="${NOTARY_PROFILE:-mac-notary}"
NOTARIZE=0
if [[ -n "$IDENTITY" ]]; then
  if xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
    NOTARIZE=1
  else
    echo "WARNING: no working notarytool profile \"$NOTARY_PROFILE\": the build is signed but NOT notarized," >&2
    echo "         so Macs will still warn on first open. See the comment at the top of this script." >&2
  fi
fi
notarize() { # <file>: send to Apple, wait for the verdict, staple the ticket on success.
  local file="$1" target="${2:-$1}"
  echo "Notarizing $(basename "$file") (usually a few minutes)"
  xcrun notarytool submit "$file" --keychain-profile "$NOTARY_PROFILE" --wait --timeout 30m \
    | tee build/notary.log || true
  grep -q "status: Accepted" build/notary.log || { echo "Apple didn't accept $(basename "$file"); see the log above and 'xcrun notarytool log <id> --keychain-profile $NOTARY_PROFILE'" >&2; exit 1; }
  xcrun stapler staple "$target"
}

rm -f "$ZIP" "$DMG"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
if (( NOTARIZE )); then
  # Notarize the app itself first and staple it, so a copy opened from the zip or dragged out of
  # the disk image carries its ticket even offline; then zip the stapled app again.
  notarize "$ZIP" "$APP"
  rm -f "$ZIP"
  ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
fi

# The disk image: the app beside a link to Applications, to drag across, on the background from
# Resources/dmg/ (dmgbuild writes the window layout without driving Finder).
if command -v uvx >/dev/null 2>&1 && uvx --quiet dmgbuild==1.6.7 -s Resources/dmg/settings.py \
    -D app="$APP" -D background=Resources/dmg/background.tiff "$APP_NAME" "$DMG"; then
  :
else
  echo "dmgbuild unavailable (uv missing or offline): building a plain disk image"
  rm -f "$DMG"
  STAGE="build/dmg"
  rm -rf "$STAGE"
  mkdir -p "$STAGE"
  ditto "$APP" "$STAGE/${APP_NAME}.app"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -quiet -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG"
  # The staging folder's Applications link would let other tools (test runners) walk /Applications.
  rm -rf "$STAGE"
fi
if [[ -n "$IDENTITY" ]]; then
  codesign --force --timestamp -s "$IDENTITY" "$DMG"
elif [[ "$SIGNER" != "-" ]]; then
  codesign --force -s "$SIGNER" "$DMG"
fi
if (( NOTARIZE )); then
  notarize "$DMG"
  spctl -a -t open --context context:primary-signature -v "$DMG"
fi

# What this build is, published beside it on its mac-app-<build> release so servers and installed apps
# can tell whether they're behind (docs/PLAN-mac-version-and-whats-new.md, M1). From this build
# on, the app reports its version, so an app that doesn't is older.
EXTRA=""
[[ "${SOURCE_HASH:-}" =~ ^[0-9a-f]{40}$ ]] && EXTRA="${EXTRA},\"source\":\"${SOURCE_HASH}\""
[[ "${SAME_APP_SINCE:-}" =~ ^[0-9]{1,9}$ ]] && EXTRA="${EXTRA},\"sameAppSince\":\"${SAME_APP_SINCE}\""
printf '{"version":"%s","build":"%s","reportsVersion":true%s}\n' "$VERSION" "$BUILD_NUMBER" "$EXTRA" > release/mac-app.json

echo "Built $APP, $DMG ($(du -h "$DMG" | cut -f1)), $ZIP ($(du -h "$ZIP" | cut -f1)) and release/mac-app.json"
