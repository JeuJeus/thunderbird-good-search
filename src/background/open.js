// SPDX-License-Identifier: AGPL-3.0-or-later

const openOnItsOwn = (api, messageId, location, windowId) =>
  api.messageDisplay.open({
    messageId,
    location,
    active: true,
    ...(location === "tab" && windowId != null ? { windowId } : {}),
  });

/** Show the message in its folder in the (active) mail tab of the given window, or the current one. */
const revealInFolder = async (api, messageId, windowId) => {
  const tabs = await api.mailTabs.query(windowId != null ? { windowId } : { currentWindow: true });
  const tab = tabs.find((t) => t.active) ?? tabs[0];
  if (!tab) return false;
  await api.tabs.update(tab.id, { active: true });
  await api.mailTabs.setSelectedMessages(tab.id, [messageId]);
  return true;
};

const focusWindow = (api, windowId) =>
  windowId != null && api.windows?.update(windowId, { focused: true }).catch(() => {});

/**
 * Open a message. `mode` is "folder" (select it in the mail tab; switches folders),
 * "tab" or "window". `windowId` is the Thunderbird window to use for "folder" and "tab";
 * without it, the current window.
 */
export const openMessage = async (api, messageId, mode, windowId = null) => {
  if (mode === "folder") {
    const revealed = await revealInFolder(api, messageId, windowId).catch(() => false);
    if (revealed) return focusWindow(api, windowId);
    await openOnItsOwn(api, messageId, "tab", windowId);
    return focusWindow(api, windowId);
  }
  await openOnItsOwn(api, messageId, mode, windowId);
  if (mode === "tab") return focusWindow(api, windowId);
};
