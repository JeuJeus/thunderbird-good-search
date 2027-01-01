// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Turns a step of chrome/steps.ts into the script Marionette runs in
// Thunderbird's chrome scope: every export of chrome/helpers.ts, declared by
// its source (values as JSON), then a call of the step with the script's
// arguments. Functions keep their source here because Node strips only the
// types of a .ts file, leaving plain JavaScript in their place.

import * as helpers from "./chrome/helpers.ts";

export { ADDON_ID } from "./chrome/helpers.ts";

/** A step: a function of JSON arguments, run in Thunderbird. */
export type Step<A extends readonly unknown[], R> = (...args: A) => Promise<R>;

/** The helpers, declared as `const`s: the same names as in helpers.ts, so a step's calls resolve to them. */
const HELPERS = Object.entries(helpers)
  .map(([name, value]) => `const ${name} = ${typeof value === "function" ? String(value) : JSON.stringify(value)};`)
  .join("\n");

/**
 * The body of the async function Marionette runs for `step`. Its arguments
 * end with Marionette's callback (see marionette.ts), which the step does not get.
 */
export const scriptOf = (step: (...args: never) => Promise<unknown>): string =>
  `${HELPERS}\nreturn (${String(step)})(...[...arguments].slice(0, -1));`;
