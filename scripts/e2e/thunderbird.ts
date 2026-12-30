// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Get a Thunderbird for the end-to-end test, and start it. A version
// ("140.0esr"; "latest" for the newest release, "esr" for the newest ESR) is downloaded once from
// Mozilla's release archive into .e2e/, checked against the archive's
// SHA512SUMS, and unpacked. Linux x86-64 only. THUNDERBIRD=/path/to/thunderbird
// uses an installed one instead.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ARCHIVE = "https://archive.mozilla.org/pub/thunderbird/releases";
const VERSIONS = "https://product-details.mozilla.org/1.0/thunderbird_versions.json";
const PLATFORM = "linux-x86_64/en-US";
/** The archive drops connections now and then: resume until this many attempts in a row add nothing. */
const MAX_STALLS = 5;
const MEGABYTE = 1_048_576;
const RETRY_MS = 2000;
const HTTP_PARTIAL = 206;
/** How long Thunderbird gets to quit before it is killed. */
const STOP_TIMEOUT_MS = 10_000;

/** The names that stand for whatever Mozilla currently ships, and their keys in product-details. */
const CURRENT: Readonly<Record<string, string>> = {
  latest: "LATEST_THUNDERBIRD_VERSION",
  esr: "THUNDERBIRD_ESR",
};

/** `version` as a release number: "latest" is the newest release (e.g. "162.0"), "esr" the newest ESR (e.g. "153.9.0esr"). */
export const resolveVersion = async (version: string): Promise<string> => {
  const key = Object.hasOwn(CURRENT, version) ? CURRENT[version] : undefined;
  if (!key) return version;
  const response = await fetch(VERSIONS);
  if (!response.ok) throw new Error(`${VERSIONS}: HTTP ${response.status}`);
  const versions = (await response.json()) as Readonly<Record<string, string | undefined>>;
  const resolved = versions[key];
  if (!resolved) throw new Error(`${VERSIONS}: no ${key}`);
  return resolved;
};

/** The tarball's name and SHA-512 for `version`, from the archive's SHA512SUMS. */
const tarballOf = async (version: string): Promise<{ readonly name: string; readonly sha512: string }> => {
  const url = `${ARCHIVE}/${version}/SHA512SUMS`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const line = (await response.text())
    .split("\n")
    .map((entry) => /^([0-9a-f]{128})\s+(\S+)$/.exec(entry.trim()))
    .find((match) => match?.[2]?.match(new RegExp(`^${PLATFORM}/thunderbird-[^/]+\\.tar\\.(xz|bz2)$`)));
  if (!line?.[1] || !line[2]) throw new Error(`${url}: no ${PLATFORM} tarball listed`);
  return { name: line[2], sha512: line[1] };
};

const sizeOf = (file: string): number => (existsSync(file) ? statSync(file).size : 0);

/** Write the body of `response` to `file`, after what it holds if `append`. */
const save = async (response: Response, file: string, append: boolean): Promise<void> => {
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const fd = openSync(file, append ? "a" : "w");
  try {
    for await (const chunk of response.body) writeFileSync(fd, chunk);
  } finally {
    closeSync(fd);
  }
};

/** Download `url` to `file`, resuming after dropped connections for as long as they make progress. */
const download = async (url: string, file: string, stalls = 0): Promise<void> => {
  const have = sizeOf(file);
  try {
    const response = await fetch(url, have ? { headers: { Range: `bytes=${have}-` } } : {});
    await save(response, file, have > 0 && response.status === HTTP_PARTIAL);
  } catch (error) {
    const stalled = sizeOf(file) > have ? 0 : stalls + 1;
    if (stalled >= MAX_STALLS) throw new Error(`${url}: download failed`, { cause: error });
    const done = Math.round(sizeOf(file) / MEGABYTE);
    console.log(`[e2e] download interrupted at ${done} MB (${String(error)}), resuming`);
    await sleep(RETRY_MS);
    await download(url, file, stalled);
  }
};

const sha512Of = (file: string): string => createHash("sha512").update(readFileSync(file)).digest("hex");

/** The thunderbird binary for `version` ("latest" and "esr" allowed), downloaded into `cache` if missing. */
export const thunderbirdBinary = async (version: string, cache: string): Promise<string> => {
  const fromEnv = process.env["THUNDERBIRD"];
  if (fromEnv) return fromEnv;
  const resolved = await resolveVersion(version);
  const dir = join(cache, `thunderbird-${resolved}`);
  const binary = join(dir, "thunderbird", "thunderbird");
  if (existsSync(binary)) return binary;
  const { name, sha512 } = await tarballOf(resolved);
  mkdirSync(dir, { recursive: true });
  const tarball = join(dir, name.split("/").at(-1) ?? "thunderbird.tar");
  console.log(`[e2e] downloading Thunderbird ${resolved}`);
  await download(`${ARCHIVE}/${resolved}/${name}`, tarball);
  if (sha512Of(tarball) !== sha512) {
    rmSync(tarball);
    throw new Error(`${tarball}: SHA-512 does not match ${ARCHIVE}/${resolved}/SHA512SUMS`);
  }
  const untar = spawnSync("tar", ["-xf", tarball, "-C", dir], { stdio: "inherit" });
  if (untar.status !== 0) throw new Error(`tar failed on ${tarball}`);
  rmSync(tarball);
  return binary;
};

const hasXvfb = (): boolean => spawnSync("sh", ["-c", "command -v xvfb-run"]).status === 0;

/**
 * Start Thunderbird on `profile` with Marionette, its output appended to `log`.
 * On a virtual display (xvfb-run) unless E2E_HEADED is set, so no window opens
 * on the desktop and the test does not fight the user for focus.
 */
export const launch = (binary: string, profile: string, log: string): ChildProcess => {
  const args = ["--marionette", "-remote-allow-system-access", "--no-remote", "--profile", profile];
  const virtual = !process.env["E2E_HEADED"];
  if (virtual && !hasXvfb()) throw new Error("xvfb-run not found: install xvfb, or set E2E_HEADED=1");
  const command = virtual ? ["xvfb-run", "-a", "-s", "-screen 0 1600x1000x24", binary, ...args] : [binary, ...args];
  const out = openSync(log, "a");
  return spawn(command[0] ?? binary, command.slice(1), {
    stdio: ["ignore", out, out],
    detached: true,
    env: {
      ...process.env,
      // Chrome scope for Marionette: newer versions take it from here, older ones from -remote-allow-system-access.
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1",
      MOZ_CRASHREPORTER_DISABLE: "1",
      MOZ_DISABLE_AUTO_SAFE_MODE: "1",
      MOZ_ENABLE_WAYLAND: "0",
    },
  });
};

/** Stop a Thunderbird started by launch(), and its virtual display, if they are still running. */
export const stop = async (child: ChildProcess): Promise<void> => {
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null) resolve();
    else
      child.once("exit", () => {
        resolve();
      });
  });
  const timeout = sleep(STOP_TIMEOUT_MS).then(() => "timeout" as const);
  if ((await Promise.race([exited, timeout])) === "timeout" && child.pid) {
    process.kill(-child.pid, "SIGKILL");
  }
};
