#!/usr/bin/env bash
# Re-export the mark's PNGs from the single source, public/assets/workbench-mark.svg.
#
#   icon-256.png   favicon, full symbol
#   icon-180.png   apple-touch-icon, full symbol
#   icon-128.png   32pt and below: the simplified symbol kept in the same file (#small)
#
# There is no 1024: the workbench runs inside its host and has no app icon of its own.
# The share card (share.png) is typeset separately from scripts/share-card.html.
#
# Needs rsvg-convert (librsvg) and python3. Run from anywhere: bash site/scripts/export-mark.sh
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
assets="$here/../public/assets"
src="$assets/workbench-mark.svg"

command -v rsvg-convert >/dev/null || { echo "export-mark: rsvg-convert (librsvg) is required" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

rsvg-convert -w 256 -h 256 "$src" -o "$assets/icon-256.png"
rsvg-convert -w 180 -h 180 "$src" -o "$assets/icon-180.png"

# The simplified symbol is a <symbol>, so the source never renders both versions.
# Lift it into a standalone file on the same 128 canvas and export that.
python3 -I - "$src" "$tmp/small.svg" <<'PY'
import re
import sys

src, out = sys.argv[1], sys.argv[2]
text = open(src, encoding="utf-8").read()
match = re.search(r'<symbol id="small"[^>]*>(.*?)</symbol>', text, re.S)
if match is None:
    sys.exit(f'export-mark: <symbol id="small"> not found in {src}')
body = match.group(1).strip()
open(out, "w", encoding="utf-8").write(
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none">'
    + body
    + "</svg>\n"
)
PY
rsvg-convert -w 128 -h 128 "$tmp/small.svg" -o "$assets/icon-128.png"

ls -l "$assets"/icon-256.png "$assets"/icon-180.png "$assets"/icon-128.png
