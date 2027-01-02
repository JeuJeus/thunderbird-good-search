// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Check build/ with Mozilla's addons-linter, the validator addons.thunderbird.net
// runs on every upload. Fails on any error or warning, except two kinds that
// come from the linter checking against Firefox: "invalid permission" for
// Thunderbird's own permissions, and keys unsupported by Firefox for Android,
// where Thunderbird add-ons never run. Warnings in vendor/ are about libraries
// shipped unchanged from their releases (pdf.js), which reviewers check against them.

import { spawnSync } from "node:child_process";
import { join } from "node:path";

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

const isVendored = ({ file }: Message): boolean => file?.startsWith("vendor/") ?? false;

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
    .filter((message) => !isFirefoxOnly(message) && !isVendored(message))
    .map((message) => describe("warning", message)),
];
const lines = [
  ...report.notices.map((message) => describe("notice", message)),
  ...problems,
  problems.length ? `addons-linter: ${String(problems.length)} problem(s)` : "addons-linter: no problems",
];
console.log(lines.join("\n"));
if (problems.length) process.exit(1);
