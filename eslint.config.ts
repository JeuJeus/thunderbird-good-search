// SPDX-License-Identifier: AGPL-3.0-or-later
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import functional from "eslint-plugin-functional";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig(
  { ignores: ["build/", "dist/", ".screenshot/", ".e2e/", "node_modules/"] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      eqeqeq: ["error", "always", { null: "ignore" }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/explicit-module-boundary-types": "error",
    },
  },
  // Upper bounds on how complex one function may get, and no changing of arguments.
  {
    rules: {
      complexity: ["error", 10],
      "max-depth": ["error", 3],
      "max-params": ["error", 4],
      "no-nested-ternary": "error",
      "no-param-reassign": ["error", { props: true }],
    },
  },
  // Functional style: no reassignment, no mutation of data, no classes or `this`.
  // State that has to change (the index, the popup's selection) lives in the
  // few places that are made for it: Maps and Sets, and the cells of core/cell.ts.
  {
    plugins: { functional },
    rules: {
      "functional/no-let": ["error", { allowInForLoopInit: true }],
      "functional/immutable-data": ["error", { ignoreImmediateMutation: true }],
      "functional/no-classes": "error",
      "functional/no-class-inheritance": "error",
      "functional/no-this-expressions": "error",
      "functional/functional-parameters": ["error", { allowRestParameter: true, enforceParameterCount: false }],
      "functional/prefer-property-signatures": "error",
      "functional/readonly-type": ["error", "keyword"],
    },
  },
  // The named exceptions: the places where data changes in place.
  {
    files: [
      // The two state primitives: a cell holds a value that is replaced, a memo caches pure results.
      "src/core/cell.ts",
      "src/core/memo.ts",
      // Hot paths, run per record and keystroke over up to ~100k messages: plain loops, no copies.
      "src/core/fuzzy.ts",
      "src/core/normalize.ts",
      "src/core/phrase.ts",
      "src/core/search.ts",
      "src/core/top-k.ts",
      // The indexes themselves: ~100k header records and millions of word postings, changed as mail arrives.
      "src/core/body-index.ts",
      "src/background/message-index.ts",
      "src/background/body-service.ts",
      // Fakes: they record what they are asked, for the tests to check; the
      // screenshot's stand-in for Thunderbird installs `messenger` and a fixed clock.
      "test/fakes/**",
      "scripts/screenshot/mock.ts",
      // The end-to-end test's protocol client (a byte buffer, pending answers) and its list of failed checks.
      "scripts/e2e/marionette.ts",
      "scripts/e2e/run.ts",
      // The GIF recorder's protocol client (pending answers) and its list of frames.
      "scripts/screenshot/gif.ts",
    ],
    rules: {
      "functional/no-let": "off",
      "functional/immutable-data": "off",
    },
  },
  // Named constants instead of magic numbers, and names that say what they hold. Tests may use literals.
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    rules: {
      "@typescript-eslint/no-magic-numbers": [
        "error",
        {
          ignore: [-1, 0, 1, 2],
          ignoreArrayIndexes: true,
          ignoreDefaultValues: true,
          enforceConst: true,
          ignoreReadonlyClassProperties: true,
          ignoreTypeIndexes: true,
        },
      ],
      // Loop indices and comparator arguments may stay short; so may object keys like the query's `f:`.
      "id-length": ["error", { min: 2, properties: "never", exceptions: ["_", "i", "j", "k", "a", "b", "T"] }],
    },
  },
  // node:test's test() returns a promise the runner awaits itself.
  {
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] },
          ],
        },
      ],
    },
  },
  // The end-to-end steps run in Thunderbird's chrome scope (scripts/e2e/chrome/): its
  // XPCOM and window internals have no types, the waits are tuned by hand against a real
  // Thunderbird, and they set what Thunderbird reads (a compose window's flags). Only
  // names, syntax and the test's own code are checked there.
  {
    files: ["scripts/e2e/chrome/**/*.ts"],
    languageOptions: { globals: globals.browser },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-magic-numbers": "off",
      "functional/immutable-data": "off",
      "functional/no-let": "off",
      // Only helpers.ts reaches Thunderbird with a step: see chrome/steps.ts.
      "no-restricted-imports": ["error", { patterns: [{ regex: "^(?!\\./helpers\\.ts$)", allowTypeImports: false }] }],
    },
  },
  // The extension runs in Thunderbird: browser globals; the tests and scripts run in Node.
  { files: ["src/**/*.ts", "scripts/screenshot/**/*.ts"], languageOptions: { globals: globals.browser } },
  {
    files: ["test/**/*.ts", "scripts/*.ts", "scripts/e2e/**/*.ts", "scripts/screenshot/gif.ts", "*.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
