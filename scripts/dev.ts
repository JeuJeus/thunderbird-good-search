// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Keep build/ up to date while developing: compile src/ with `tsc --watch`,
// and copy the static files (manifest, pages, styles, icons) whenever they
// change, and pdf.js from node_modules once, as scripts/build.sh does. Load build/manifest.json as a temporary add-on; after a change,
// click Reload in Thunderbird's Debug Add-ons page.

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, watch } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const src = join(root, "src");
const build = join(root, "build");

/** Everything in src/ that is not TypeScript (or types for it) ships as it is. */
const isStatic = (path: string): boolean =>
  !path.endsWith(".ts") && !path.endsWith(".d.mts") && !path.split(/[\\/]/).some((part) => part.startsWith("."));

/** pdf.js, unchanged from its npm release, to read PDF attachments (src/background/pdf-text.ts). */
const PDFJS_FILES: readonly string[] = ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "LICENSE"];

/** Copy one static file to build/, or remove it there if it is gone from src/. */
const sync = (path: string): void => {
  const from = join(src, path);
  const to = join(build, path);
  if (!existsSync(from)) {
    rmSync(to, { force: true, recursive: true });
    return;
  }
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[dev] copied ${relative(root, from)}`);
};

rmSync(build, { force: true, recursive: true });
cpSync(src, build, { recursive: true, filter: (path) => path === src || isStatic(relative(src, path)) });
mkdirSync(join(build, "vendor", "pdfjs"), { recursive: true });
for (const file of PDFJS_FILES) {
  cpSync(
    join(root, "node_modules", "pdfjs-dist", file),
    join(build, "vendor", "pdfjs", file.split("/").at(-1) ?? file),
  );
}

watch(src, { recursive: true }, (_event, path) => {
  if (path && isStatic(path)) sync(path);
});

const tsc = spawn(
  join(root, "node_modules", ".bin", "tsc"),
  ["-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"],
  {
    cwd: root,
    stdio: "inherit",
  },
);
tsc.on("exit", (code) => process.exit(code ?? 0));
console.log("[dev] building into build/: load build/manifest.json, and Reload after a change. Ctrl+C stops.");
