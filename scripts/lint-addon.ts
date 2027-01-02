// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Check build/ with Mozilla's addons-linter, the validator addons.thunderbird.net
// runs on every upload. Fails on any error or warning, except two kinds that
// come from the linter checking against Firefox: "invalid permission" for
// Thunderbird's own permissions, and keys unsupported by Firefox for Android,
// where Thunderbird add-ons never run. pdf.js, shipped unchanged from its
// release (which reviewers check it against), may have the warnings it is
// known to have, in its own files; any other warning there still fails.

import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { PDFJS_DIR, PDFJS_FILES } from "./vendor.ts";

/** Thunderbird-only permissions in src/manifest.json, which the linter does not know. */
const THUNDERBIRD_PERMISSIONS: readonly string[] = ["accountsRead", "messagesRead", "messagesTagsList"];

interface Message {
  readonly code: string;
  readonly message: string;
  readonly description?: string | readonly string[];
  readonly file?: string;
}

interface Report {
  readonly errors: readonly Message[];
  readonly warnings: readonly Message[];
  readonly notices: readonly Message[];
}

/** Warning codes about Firefox for Android. */
const ANDROID_WARNINGS: ReadonlySet<string> = new Set([
  "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION",
  "PERMISSION_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION",
]);

const root = join(import.meta.dirname, "..");

const isThunderbirdPermission = ({ code, message }: Message): boolean =>
  code === "MANIFEST_PERMISSIONS" && THUNDERBIRD_PERMISSIONS.some((name) => message.includes(`"${name}"`));

const isFirefoxOnly = (message: Message): boolean =>
  isThunderbirdPermission(message) || ANDROID_WARNINGS.has(message.code);

/** What addons-linter says of pdf.js: it loads parts of itself with import() of a computed URL. */
const PDFJS_WARNINGS: ReadonlySet<string> = new Set(["UNSAFE_VAR_ASSIGNMENT"]);
const PDFJS_PATHS: ReadonlySet<string> = new Set(PDFJS_FILES.map((file) => `${PDFJS_DIR}/${basename(file)}`));

const isKnownInPdfJs = ({ code, file }: Message): boolean =>
  PDFJS_WARNINGS.has(code) && file !== undefined && PDFJS_PATHS.has(file);

const describe = (kind: string, { code, message, file }: Message): string =>
  `${kind} ${code}: ${message}${file ? ` (${file})` : ""}`;

const run = spawnSync(join(root, "node_modules", ".bin", "addons-linter"), ["--output", "json", "build"], {
  cwd: root,
  encoding: "utf8",
});
if (run.error) throw run.error;

const report = JSON.parse(run.stdout) as Report;
const problems = [
  ...report.errors.map((message) => describe("error", message)),
  ...report.warnings
    .filter((message) => !isFirefoxOnly(message) && !isKnownInPdfJs(message))
    .map((message) => describe("warning", message)),
];
const lines = [
  ...report.notices.map((message) => describe("notice", message)),
  ...problems,
  problems.length ? `addons-linter: ${String(problems.length)} problem(s)` : "addons-linter: no problems",
];
console.log(lines.join("\n"));
if (problems.length) process.exit(1);
