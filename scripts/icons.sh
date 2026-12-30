#!/usr/bin/env bash
# Render the add-on icon to docs/icon-{32,64,128}.png, for the addons.thunderbird.net listing.
# 32 px from the small master (src/icons/icon.svg), 64 and 128 px from the large one (icon-128.svg).
# Needs rsvg-convert (librsvg).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
rsvg-convert -w 32 -h 32 "$root/src/icons/icon.svg" -o "$root/docs/icon-32.png"
for size in 64 128; do
  rsvg-convert -w "$size" -h "$size" "$root/src/icons/icon-128.svg" -o "$root/docs/icon-$size.png"
done
ls "$root"/docs/icon-*.png
