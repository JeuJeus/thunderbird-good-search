// SPDX-License-Identifier: AGPL-3.0-or-later
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["dist/", "node_modules/"] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: {
      "no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
      "no-var": "error",
    },
  },
  // Upper bounds on how complex one function may get, and no changing of arguments (tests included).
  {
    rules: {
      complexity: ["error", 10],
      "max-depth": ["error", 3],
      "max-params": ["error", 4],
      "no-nested-ternary": "error",
      "no-param-reassign": ["error", { props: true }],
    },
  },
  // Named constants instead of magic numbers, and names that say what they hold. Tests may use literals.
  {
    files: ["src/**/*.js", "scripts/**/*.js"],
    rules: {
      "no-magic-numbers": [
        "error",
        { ignore: [-1, 0, 1, 2], ignoreArrayIndexes: true, ignoreDefaultValues: true, enforceConst: true },
      ],
      // Loop indices and comparator arguments may stay short; so may object keys like the query's `f:`.
      "id-length": ["error", { min: 2, properties: "never", exceptions: ["_", "i", "j", "k", "a", "b"] }],
    },
  },
  // The extension runs in Thunderbird: browser globals plus the WebExtension namespaces.
  {
    files: ["src/**/*.js"],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions, messenger: "readonly" } },
  },
  { files: ["test/**/*.js", "scripts/**/*.js", "*.config.js"], languageOptions: { globals: globals.node } },
  // The screenshot page runs the popup in a browser.
  { files: ["scripts/screenshot/**/*.js"], languageOptions: { globals: globals.browser } },
];
