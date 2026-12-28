// SPDX-License-Identifier: AGPL-3.0-or-later

const { version } = browser.runtime.getManifest();
document.getElementById("status").textContent = `Extension v${version} is running.`;
