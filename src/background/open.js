// SPDX-License-Identifier: AGPL-3.0-or-later

const openOnItsOwn = (api, messageId, location) => api.messageDisplay.open({ messageId, location, active: true });

/** Show the message in its folder in the (active) mail tab of the current window. */
const revealInFolder = async (api, messageId) => {
  const tabs = await api.mailTabs.query({ currentWindow: true });
  const tab = tabs.find((t) => t.active) ?? tabs[0];
  if (!tab) return false;
  await api.tabs.update(tab.id, { active: true });
  await api.mailTabs.setSelectedMessages(tab.id, [messageId]);
  return true;
};

/**
 * Open a message. `mode` is "folder" (select it in the mail tab; switches folders),
 * "tab" or "window".
 */
export const openMessage = async (api, messageId, mode) => {
  if (mode === "folder") {
    const revealed = await revealInFolder(api, messageId).catch(() => false);
    if (revealed) return;
    return openOnItsOwn(api, messageId, "tab");
  }
  return openOnItsOwn(api, messageId, mode);
};
