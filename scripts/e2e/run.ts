// SPDX-License-Identifier: AGPL-3.0-or-later
//
// End-to-end test: the built add-on in a real Thunderbird.
//   node scripts/e2e/run.ts [version]     version: 140.0esr (default), latest, esr, or any release
// Builds a throwaway profile with made-up mail (profile.ts), installs
// dist/good-search-<version>.xpi like a user would, and drives it over
// Marionette (marionette.ts, chrome.ts, chrome/steps.ts): the shortcut, indexing, the query
// language, suggestions, the preview, restart, the open modes, Esc and the
// settings page. Exits non-zero if any check fails. Thunderbird, profiles and
// its log (thunderbird.log) go to .e2e/ (E2E_DIR); Linux only.
//
// Thunderbird starts four times: once without the add-on to parse the mail,
// twice with the add-on in its main process (so the test can read the popup's
// page) for the search checks and a restart, and once as a user runs it, with
// the add-on in its own process, for what keys open and close and for errors.

import { cpSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ADDON_ID, scriptOf, type Step } from "./chrome.ts";
import * as steps from "./chrome/steps.ts";
import { FEEDBACK_ADDRESS } from "../../src/core/feedback.ts";
import { connectMarionette, type Marionette } from "./marionette.ts";
import { addPref, MAIL, makeProfile, sentAt } from "./profile.ts";
import { launch, stop, thunderbirdBinary } from "./thunderbird.ts";

const root = join(import.meta.dirname, "..", "..");
const work = process.env["E2E_DIR"] ?? join(root, ".e2e");
const port = Number(process.env["E2E_PORT"] ?? "2829");
const version = process.argv[2] ?? "140.0esr";
/** The links in the About section of the settings page: source code, feedback, listing. */
const ABOUT_LINKS = 3;
const now = Date.now();
const log = join(work, "thunderbird.log");

const manifest = JSON.parse(readFileSync(join(root, "src", "manifest.json"), "utf8")) as { readonly version: string };
const xpi = join(root, "dist", `good-search-${manifest.version}.xpi`);

// --- checks ------------------------------------------------------------------

const failures: string[] = [];

const check = (name: string, ok: boolean, detail: unknown = ""): void => {
  if (!ok) failures.push(name);
  const shown = ok || detail === "" ? "" : `\n    got: ${JSON.stringify(detail)}`;
  console.log(`${ok ? "✔" : "✖"} ${name}${shown}`);
};

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

// --- the test mail, as the popup shows it ---------------------------------------

const INVOICE = "Invoice March";
const CONTRACT = "Signed contract";
const REPORT = "Weekly report";
const GREETINGS = "Grüße aus München";
const TRAVEL = "Travel booking 2019";
const RELEASE = "Release notes 2.0";
const ALL = [INVOICE, CONTRACT, REPORT, GREETINGS, TRAVEL, RELEASE];

const DAYS_BEFORE_REPORT = 13;
const localDay = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");

/** Each query, and the subjects it must find (in any order). */
const QUERIES: readonly (readonly [string, readonly string[]])[] = [
  ["", ALL],
  ["invoice", [INVOICE]],
  ["invoce", [INVOICE]],
  ["from:anna", [INVOICE]],
  ["f:bob", [CONTRACT]],
  ["to:team", [RELEASE]],
  ["s:weekly", [REPORT]],
  ["is:unread", [CONTRACT, RELEASE]],
  ["is:flagged", [REPORT]],
  ["has:attachment", [CONTRACT]],
  ["flux", [REPORT]],
  ["body:hoverboard", [CONTRACT]],
  ['"weekly report"', [REPORT]],
  ['"report weekly"', []],
  ["muller", [GREETINGS]],
  ["munchen", [GREETINGS]],
  ["grusse", [GREETINGS]],
  ["gruße", [GREETINGS]],
  ["in:archive", [TRAVEL]],
  ["in:work/inbox", [RELEASE]],
  ["before:2020", [TRAVEL]],
  ["older:1y", [TRAVEL]],
  ["newer:30d", [INVOICE, CONTRACT, REPORT, GREETINGS, RELEASE]],
  [`after:${localDay(sentAt(DAYS_BEFORE_REPORT, now))}`, [REPORT, GREETINGS, RELEASE]],
  ["proj*", [CONTRACT, RELEASE]],
  ["*board", [CONTRACT]],
  ["-invoice is:read", [REPORT, GREETINGS, TRAVEL]],
  ["pdf", [CONTRACT]],
  ["contract.pdf", [CONTRACT]],
  // Words only the text of the attached PDF has.
  ["flywheel", [CONTRACT]],
  ['"flywheel warranty"', [CONTRACT]],
];

// --- running Thunderbird ----------------------------------------------------------

/** A copy of the base profile, for one way of running the add-on. */
const copyProfile = (from: string, to: string): string => {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  return to;
};

/** Start Thunderbird on `profile`, run `steps` against it and give back what they return, and quit it, whatever happens. */
const session = async <T>(binary: string, profile: string, steps: (tb: Marionette) => Promise<T>): Promise<T> => {
  const child = launch(binary, profile, log);
  try {
    const tb = await connectMarionette(port);
    try {
      return await steps(tb);
    } finally {
      await tb.quit();
    }
  } finally {
    await stop(child);
  }
};

/** Run `fn` of chrome/steps.ts in Thunderbird with `args`: what it returns. */
const step = <A extends readonly unknown[], R>(tb: Marionette, fn: Step<A, R>, ...args: A): Promise<R> =>
  tb.run<R>(scriptOf(fn), ...args);

const searchChecks = async (tb: Marionette): Promise<void> => {
  for (const [query, expected] of QUERIES) {
    const { results } = await step(tb, steps.searchFor, query);
    const found = results.map(({ subject }) => subject);
    check(
      `search ${JSON.stringify(query)} finds ${expected.length ? expected.join(", ") : "nothing"}`,
      sameSet(found, expected),
      found,
    );
  }
  const greetings = await step(tb, steps.searchFor, "grusse");
  check('"grusse" highlights "Grüße" in the subject', greetings.results[0]?.marked === "Grüße", greetings.results[0]);
  const flux = await step(tb, steps.searchFor, "flux");
  check(
    "a match in the text shows a snippet",
    flux.results[0]?.snippet?.includes("Flux capacitor") === true,
    flux.results[0],
  );
  const suggested = await step(tb, steps.suggest, "from:an");
  check("from:an suggests Anna first", suggested[0] === "from:Anna Example <anna@example.invalid>", suggested);
  const preview = await step(tb, steps.preview, "invoice");
  check(
    "holding Ctrl previews the message text",
    preview.shown && preview.text.includes("420 euros") && preview.hiddenAfter,
    preview,
  );
};

/** `thunderbird`: the version running, as Thunderbird reports it. */
const firstStart = async (tb: Marionette, thunderbird: string): Promise<void> => {
  const installed = await step(tb, steps.install, xpi);
  check(
    "installs from file, with its shortcut and toolbar button",
    installed.active === true && installed.shortcut === true && installed.button === true,
    installed,
  );
  const opened = await step(tb, steps.openAndWait);
  check("Alt+Shift+Space opens the popup", opened.opened);
  check(
    `indexes all ${MAIL.length} messages and their text`,
    opened.status === `${MAIL.length} messages`,
    opened.status,
  );
  await searchChecks(tb);
  const feedback = await step(tb, steps.feedback);
  check(
    "Feedback in the footer opens a new mail to the feedback address",
    feedback.opened && feedback.to?.join() === FEEDBACK_ADDRESS,
    feedback,
  );
  check(
    "the feedback mail names the add-on and Thunderbird versions",
    feedback.subject === `Good Search ${manifest.version}: feedback` &&
      feedback.lines?.includes(`Good Search ${manifest.version}`) === true &&
      feedback.lines.includes(`Thunderbird ${thunderbird}`),
    feedback,
  );
  const about = await step(tb, steps.about);
  check("About in the footer opens the settings, with their links", about.opened && about.links === ABOUT_LINKS, about);
  const { log: logged } = await step(tb, steps.diagnostics);
  const read = logged.map((line) => Number(/read (\d+) texts/.exec(line)?.[1] ?? 0)).reduce((a, b) => a + b, 0);
  check(`reads the text of all ${MAIL.length} messages`, read === MAIL.length, logged);
};

const restart = async (tb: Marionette): Promise<void> => {
  const started = await step(tb, steps.started);
  check("after a restart the add-on is back", started.active && started.shortcut, started);
  const opened = await step(tb, steps.openAndWait);
  check(
    "after a restart the index is ready",
    opened.opened && opened.status?.endsWith(`${MAIL.length} messages`) === true,
    opened,
  );
  const { log: logged } = await step(tb, steps.diagnostics);
  check(
    "after a restart the header index is carried over, not rebuilt from nothing",
    logged.some((line) => line.includes(`carried over ${MAIL.length} messages`)),
    logged,
  );
  check(
    "after a restart the text index is loaded, not read again",
    logged.some((line) => line.includes(`loaded the text index of ${MAIL.length} messages`)) &&
      !logged.some((line) => line.includes("reading the text")),
    logged,
  );
  const flux = await step(tb, steps.searchFor, "flux");
  check("after a restart the message text is searchable", flux.results[0]?.subject === REPORT, flux.results);
};

const asUserRunsIt = async (tb: Marionette): Promise<void> => {
  const installed = await step(tb, steps.install, xpi);
  check("installs in Thunderbird's normal setup", installed.active === true, installed);
  const esc = await step(tb, steps.keys, "", "Escape", {});
  check("Esc closes the popup", esc.closed, esc);
  const enter = await step(tb, steps.keys, "weekly", "Enter", {});
  check(
    "Enter shows the message in its folder and closes the popup",
    enter.closed && enter.selectedInFolder === REPORT,
    enter,
  );
  const shift = await step(tb, steps.keys, "contract", "Enter", { shift: true });
  check("Shift+Enter opens the message in a tab", shift.closed && shift.messageTab === CONTRACT, shift);
  const ctrl = await step(tb, steps.keys, "release", "Enter", { ctrl: true });
  check("Ctrl+Enter opens the message in a window", ctrl.closed && ctrl.messageWindow === RELEASE, ctrl);
  const toggled = await step(tb, steps.keys, "", "shortcut", {});
  check("the shortcut again closes the popup", toggled.closed, toggled);
  const settings = await step(tb, steps.settings);
  check("the settings page loads in the Add-ons Manager", settings.loaded);
  const { errors } = await step(tb, steps.diagnostics);
  check("no script errors from the add-on", errors.length === 0, errors);
};

// --- main ------------------------------------------------------------------------------

const binary = await thunderbirdBinary(version, work);
console.log(`[e2e] ${binary}, add-on ${ADDON_ID} from ${xpi}, log in ${log}`);

const base = join(work, "profile-base");
makeProfile(base, port, now);
const tested = await session(binary, base, async (tb) => {
  const parsed = await step(tb, steps.prepare);
  check(`Thunderbird ${parsed.version} parses the ${MAIL.length} test messages`, parsed.total === MAIL.length, parsed);
  return parsed.version;
});

const inProcess = copyProfile(base, join(work, "profile-in-process"));
addPref(inProcess, "extensions.webextensions.remote", false);
await session(binary, inProcess, (tb) => firstStart(tb, tested));
await session(binary, inProcess, restart);

const normal = copyProfile(base, join(work, "profile-normal"));
await session(binary, normal, asUserRunsIt);

console.log(
  failures.length
    ? `\n${failures.length} check(s) failed on Thunderbird ${tested}`
    : `\nall checks passed on Thunderbird ${tested}`,
);
process.exitCode = failures.length ? 1 : 0;
