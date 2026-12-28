#!/usr/bin/env bash
# Package the extension in src/ into dist/good-search-<version>.xpi
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$root/src/manifest.json")"
mkdir -p "$root/dist"
out="$root/dist/good-search-$version.xpi"
rm -f "$out"
(cd "$root/src" && zip -qr -X "$out" . -x '.*')
echo "$out"
