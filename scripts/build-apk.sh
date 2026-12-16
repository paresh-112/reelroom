#!/usr/bin/env bash
# Builds the signed release APK into dist/: reelroom.apk, reelroom.apk.sha256, version.json.
# Usage: scripts/build-apk.sh <versionName> <versionCode> [siteUrl] [updateUrl] ["release notes"]
# Leave siteUrl empty ("") for a release: the app then reads the website address from site.json in the releases repo.
# Env: SITE_CONFIG_URL overrides where that site.json is read from (local tests).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION_NAME=${1:?versionName, e.g. 0.1.0}
VERSION_CODE=${2:?versionCode, e.g. 1}
SITE_URL=${3:-}
UPDATE_URL=${4:-https://github.com/paresh-112/reelroom-releases/releases/latest/download/version.json}
NOTES=${5:-}
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}
(cd android && ./gradlew -q :app:assembleRelease \
  -PversionName="$VERSION_NAME" -PversionCode="$VERSION_CODE" \
  -PreelroomUrl="$SITE_URL" -PupdateUrl="$UPDATE_URL" ${SITE_CONFIG_URL:+-PsiteConfigUrl="$SITE_CONFIG_URL"})
mkdir -p dist
cp android/app/build/outputs/apk/release/app-release.apk dist/reelroom.apk
(cd dist && shasum -a 256 reelroom.apk > reelroom.apk.sha256)
node -e '
const [name, code, notes] = process.argv.slice(1);
require("fs").writeFileSync("dist/version.json", JSON.stringify({ versionCode: Number(code), versionName: name, apk: "reelroom.apk", notes }, null, 2) + "\n");
' "$VERSION_NAME" "$VERSION_CODE" "$NOTES"
ls -la dist
