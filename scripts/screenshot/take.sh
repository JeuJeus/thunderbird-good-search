#!/usr/bin/env bash
# Render the popup with the dummy mail in data.js into docs/screenshot.png.
# Needs python3 and Chromium or Chrome (set CHROME to its path if not on PATH).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
chrome="${CHROME:-$(command -v chromium || command -v chromium-browser || command -v google-chrome)}"
port="${PORT:-18431}"
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$root" >/dev/null 2>&1 &
server=$!
trap 'kill $server' EXIT
sleep 1
"$chrome" --headless=new --no-sandbox --disable-gpu --lang=en-US --hide-scrollbars \
  --window-size=800,488 --force-device-scale-factor=2 --virtual-time-budget=3000 \
  --screenshot="$root/docs/screenshot.png" "http://127.0.0.1:$port/scripts/screenshot/index.html" 2>/dev/null
echo "$root/docs/screenshot.png"
