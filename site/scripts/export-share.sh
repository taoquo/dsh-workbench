#!/usr/bin/env bash
# Render the share card: scripts/share-card.html → public/assets/share.png (1200×630).
# The page is plain HTML and CSS, so any browser at that viewport gives the
# same picture; this uses headless Google Chrome.
#
# Needs Google Chrome (set CHROME=/path/to/chrome elsewhere) and sips.
# Run from anywhere: bash site/scripts/export-share.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../public/assets/share.png"
chrome="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
[ -x "$chrome" ] || { echo "export-share: Chrome not found; set CHROME=/path/to/chrome" >&2; exit 1; }

profile="$(mktemp -d)"
trap 'rm -rf "$profile"' EXIT

"$chrome" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1200,630 --virtual-time-budget=3000 --user-data-dir="$profile" \
  --screenshot="$out" "file://$here/share-card.html" >/dev/null 2>&1

sips -g pixelWidth -g pixelHeight "$out" | tail -2
