// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Copy pdf.js, unchanged from its npm release, into build/vendor/pdfjs/ to read
// PDF attachments (src/background/pdf-text.ts). Used by scripts/build.sh (run
// as `node scripts/vendor.ts <build dir>`) and scripts/dev.ts.

import { cpSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(import.meta.dirname, "..");

/** The files of pdfjs-dist that ship, as addons-linter sees them in build/. */
export const PDFJS_FILES: readonly string[] = ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "LICENSE"];
export const PDFJS_DIR = "vendor/pdfjs";

export const copyVendored = (build: string): void => {
  const to = join(build, PDFJS_DIR);
  mkdirSync(to, { recursive: true });
  for (const file of PDFJS_FILES) cpSync(join(root, "node_modules", "pdfjs-dist", file), join(to, basename(file)));
};

if (import.meta.main) copyVendored(process.argv[2] ?? join(root, "build"));
