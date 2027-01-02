#!/usr/bin/env bash
# Compile src/ into build/ (TypeScript to JavaScript, static files copied as they are),
# then package build/ into dist/good-search-<version>.xpi.
# The XPI holds plain, unminified JavaScript: what tsc emits, nothing bundled, and pdf.js as it is released.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
rm -rf build
./node_modules/.bin/tsc -p tsconfig.build.json
# Everything in src/ that is not TypeScript ships as it is: manifest, pages, styles, icons.
(cd src && find . -type f ! -name '*.ts' ! -name '*.d.mts' ! -name '.*' -exec cp --parents {} ../build/ \;)
# pdf.js, unchanged from its npm release, to read PDF attachments (src/background/pdf-text.ts).
mkdir -p build/vendor/pdfjs
cp node_modules/pdfjs-dist/build/pdf.min.mjs node_modules/pdfjs-dist/build/pdf.worker.min.mjs node_modules/pdfjs-dist/LICENSE build/vendor/pdfjs/

version="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version' build/manifest.json)"
mkdir -p dist
out="$root/dist/good-search-$version.xpi"
rm -f "$out"
(cd build && zip -qr -X "$out" . -x '.*' '*/.*')
echo "$out"
