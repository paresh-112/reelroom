#!/usr/bin/env bash
# Publishes dist/ (built by scripts/build-apk.sh) to the public releases repo by pushing the files over SSH as the
# owner. No GitHub login, token or browser needed: your personal SSH key (the "github-personal" host) is enough.
#
#   reelroom.apk, reelroom.apk.sha256, version.json  ->  https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/
#
# The website's Download button and the app's update check read these files. Usage: scripts/publish-downloads.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REPO_SSH=${RELEASES_REPO_SSH:-git@github-personal:paresh-112/reelroom-releases.git}

for f in dist/reelroom.apk dist/reelroom.apk.sha256 dist/version.json; do
  [ -f "$f" ] || { echo "Missing $f: run scripts/build-apk.sh first"; exit 1; }
done
( cd dist && shasum -a 256 -c reelroom.apk.sha256 )
VERSION=$(node -e 'console.log(require("./dist/version.json").versionName)')
# Commit as the identity configured in this project (paresh-112), never the machine-wide one.
NAME=$(git config user.name) && EMAIL=$(git config user.email)

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
git clone -q --depth 1 "$REPO_SSH" "$WORK/r"
cp dist/reelroom.apk dist/reelroom.apk.sha256 dist/version.json "$WORK/r/"
cd "$WORK/r"
git add reelroom.apk reelroom.apk.sha256 version.json
if git diff --cached --quiet; then echo "Nothing new to publish."; exit 0; fi
git -c user.name="$NAME" -c user.email="$EMAIL" commit -q -m "ReelRoom $VERSION"
git push -q origin HEAD:main
echo "Published ReelRoom $VERSION."
echo "Download: https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/reelroom.apk"
echo "Next: delete the local copies: rm -rf dist"
