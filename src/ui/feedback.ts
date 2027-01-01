// SPDX-License-Identifier: AGPL-3.0-or-later

import { feedbackMail } from "../core/feedback.ts";
import type { Messenger } from "../thunderbird.ts";

/** A new feedback mail in Thunderbird, with this add-on's and Thunderbird's versions and the system filled in. */
export const openFeedbackMail = async (api: Messenger): Promise<void> => {
  const [browser, platform] = await Promise.all([api.runtime.getBrowserInfo(), api.runtime.getPlatformInfo()]);
  await api.compose.beginNew(
    feedbackMail({
      addonVersion: api.runtime.getManifest().version,
      thunderbirdVersion: browser.version,
      os: platform.os,
      arch: platform.arch,
    }),
  );
};
