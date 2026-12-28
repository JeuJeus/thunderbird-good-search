#!/usr/bin/env bash
# Package the extension in src/ into dist/good-search-<version>.xpi
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' "$root/src/manifest.json")"
mkdir -p "$root/dist"
out="$root/dist/good-search-$version.xpi"
rm -f "$out"
# Leave out dotfiles at any depth (.DS_Store, editor swap files, ...).
(cd "$root/src" && zip -qr -X "$out" . -x '.*' '*/.*')
echo "$out"
