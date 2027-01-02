#!/usr/bin/env bash
# Render the popup with the dummy mail in data.ts into docs/screenshot-light.png and docs/screenshot-dark.png.
# 800x410 CSS pixels at 1.5x scale gives 1200x615 images.
# With "gif": record typing a search, moving, peeking and opening into docs/demo-{light,dark}.gif (gif.ts).
# Needs python3 and Chromium or Chrome (set CHROME to its path if not on PATH); the GIF also ffmpeg.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
chrome="${CHROME:-$(command -v chromium || command -v chromium-browser || command -v google-chrome)}"
port="${PORT:-18431}"
out="$root/.screenshot"
rm -rf "$out"
"$root/node_modules/.bin/tsc" -p "$root/tsconfig.screenshot.json"
# The real popup page, running mock.js (the real popup over dummy mail) in place of popup.js.
sed -e 's|href="popup.css"|href="../../src/popup/popup.css"|' -e 's|src="popup.js"|src="mock.js"|' \
  "$root/src/popup/popup.html" >"$out/scripts/screenshot/index.html"
grep -q 'src="mock.js"' "$out/scripts/screenshot/index.html"
cp "$root/src/popup/popup.css" "$out/src/popup/"
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$out" >/dev/null 2>&1 &
server=$!
trap 'kill $server' EXIT
sleep 1
url="http://127.0.0.1:$port/scripts/screenshot/index.html"
if [[ ${1:-} == gif ]]; then
  for theme in light dark; do
    node "$root/scripts/screenshot/gif.ts" "$chrome" "$url?gif" "$root/docs/demo-$theme.gif" "$theme"
  done
  exit
fi
for theme in light dark; do
  flags=()
  [[ $theme == dark ]] && flags=(--force-dark-mode)
  "$chrome" --headless=new --no-sandbox --disable-gpu --lang=en-US --hide-scrollbars "${flags[@]}" \
    --window-size=800,410 --force-device-scale-factor=1.5 --virtual-time-budget=3000 \
    --screenshot="$root/docs/screenshot-$theme.png" "$url" 2>/dev/null
  echo "$root/docs/screenshot-$theme.png"
done
