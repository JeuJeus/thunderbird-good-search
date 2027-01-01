import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scriptOf } from "../../scripts/e2e/chrome.ts";
import * as steps from "../../scripts/e2e/chrome/steps.ts";

const chromeDir = join(import.meta.dirname, "..", "..", "scripts", "e2e", "chrome");

// Only exports reach Thunderbird (helpers with every step, a step on its own), so a
// top-level declaration that is not exported would be missing there.
test("everything declared at the top of the chrome-scope files is exported", () => {
  for (const file of ["helpers.ts", "steps.ts"]) {
    const source = readFileSync(join(chromeDir, file), "utf8");
    const local = source.match(/^(?:const|let|var|function|async function|class) \w+/gm) ?? [];
    assert.deepEqual(local, [], `${file} declares without export`);
  }
});

test("every step becomes a script that compiles", () => {
  // The constructor of async functions, as Marionette wraps a script in one.
  const AsyncFunction = (async () => {
    await Promise.resolve();
  }).constructor as new (body: string) => unknown;
  for (const [name, step] of Object.entries(steps)) {
    assert.doesNotThrow(() => new AsyncFunction(scriptOf(step)), `step ${name}`);
  }
});
