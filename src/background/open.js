// SPDX-License-Identifier: AGPL-3.0-or-later

/** Where a message can be opened: see openMessage(). */
export const OPEN_MODES = new Set(["folder", "tab", "window"]);

/** The `{id, mode}` of a well-formed `{type: "open"}` message from the popup, or null. */
export const parseOpenRequest = (message) =>
  message?.type === "open" && Number.isInteger(message.id) && OPEN_MODES.has(message.mode)
    ? { id: message.id, mode: message.mode }
    : null;

/**
 * Whether Thunderbird still knows the message. A message deleted while its folder
 * was being indexed can linger in the index (a "ghost"); opening it would fail.
 */
export const messageExists = async (api, messageId) => {
  try {
    return Boolean(await api.messages.get(messageId));
  } catch {
    return false;
  }
};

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
  const revealed = mode === "folder" && (await revealInFolder(api, messageId, windowId).catch(() => false));
  if (!revealed) await openOnItsOwn(api, messageId, mode === "folder" ? "tab" : mode, windowId);
  if (mode !== "window") await focusWindow(api, windowId);
};
