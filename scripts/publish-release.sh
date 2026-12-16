#!/usr/bin/env bash
# Publishes dist/ (built by scripts/build-apk.sh) as a GitHub Release in the public releases repo.
# Needs the GitHub CLI logged in as the owner: `gh auth login` (account paresh-112).
# Usage: scripts/publish-release.sh <versionName> "<release notes>"
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=${1:?versionName, e.g. 0.2.0}
NOTES=${2:-"ReelRoom $VERSION"}
REPO=${RELEASES_REPO:-paresh-112/reelroom-releases}

for f in dist/reelroom.apk dist/reelroom.apk.sha256 dist/version.json; do
  [ -f "$f" ] || { echo "Missing $f: run scripts/build-apk.sh first"; exit 1; }
done
WHO=$(gh api user --jq .login)
[ "$WHO" = "${REPO%%/*}" ] || { echo "gh is logged in as '$WHO', but $REPO belongs to '${REPO%%/*}'. Run: gh auth login"; exit 1; }
BUILT=$(node -e 'console.log(require("./dist/version.json").versionName)')
[ "$BUILT" = "$VERSION" ] || { echo "dist/ was built for version $BUILT, not $VERSION"; exit 1; }
( cd dist && shasum -a 256 -c reelroom.apk.sha256 )

gh release create "v$VERSION" dist/reelroom.apk dist/reelroom.apk.sha256 dist/version.json \
  --repo "$REPO" --title "ReelRoom $VERSION" --notes "$NOTES"
echo "Published: https://github.com/$REPO/releases/tag/v$VERSION"
echo "Next: delete the local APK copies: rm -rf dist"
