// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For CI: the Thunderbird version the end-to-end test will use, as a GitHub
// Actions step output ("version=162.0"), so the download can be cached under it.
//   node scripts/e2e/version.ts latest|140.0esr|…

import { latestVersion } from "./thunderbird.ts";

const requested = process.argv[2] ?? "140.0esr";
console.log(`version=${requested === "latest" ? await latestVersion() : requested}`);
