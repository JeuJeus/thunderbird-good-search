// SPDX-License-Identifier: AGPL-3.0-or-later

console.log("[good-search] background script loaded");

browser.runtime.onInstalled.addListener(({ reason, temporary }) => {
  console.log(`[good-search] installed (reason: ${reason}, temporary: ${temporary})`);
});
