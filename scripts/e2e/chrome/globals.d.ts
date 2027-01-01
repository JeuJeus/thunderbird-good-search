// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The globals of Thunderbird's chrome scope, where helpers.ts and steps.ts
// run. Untyped: Thunderbird's internals have no type declarations, so only
// names and the test's own code are checked.

declare const Services: any;
declare const Cc: any;
declare const Ci: any;
declare const ChromeUtils: any;
declare const WebExtensionPolicy: any;
declare const FileUtils: any;
