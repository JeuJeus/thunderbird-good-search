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
  // The extension runs in Thunderbird: browser globals plus the WebExtension namespaces.
  {
    files: ["src/**/*.js"],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions, messenger: "readonly" } },
  },
  { files: ["test/**/*.js", "scripts/**/*.js", "*.config.js"], languageOptions: { globals: globals.node } },
  // The screenshot page runs the popup in a browser.
  { files: ["scripts/screenshot/**/*.js"], languageOptions: { globals: globals.browser } },
];
