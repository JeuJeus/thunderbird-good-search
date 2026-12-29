// SPDX-License-Identifier: AGPL-3.0-or-later

import { isOpenMode, type OpenMode } from "../core/settings.ts";
import type { Messenger } from "../thunderbird.ts";

export interface OpenRequest {
  readonly id: number;
  readonly mode: OpenMode;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** The `{id, mode}` of a well-formed `{type: "open"}` message from the popup, or null. */
export const parseOpenRequest = (message: unknown): OpenRequest | null => {
  if (!isRecord(message) || message["type"] !== "open") return null;
  const { id, mode } = message;
  return typeof id === "number" && Number.isInteger(id) && isOpenMode(mode) ? { id, mode } : null;
};

/**
 * Whether Thunderbird still knows the message. A message deleted while its folder
 * was being indexed can linger in the index (a "ghost"); opening it would fail.
 */
export const messageExists = async (
  api: { readonly messages: Pick<Messenger["messages"], "get"> },
  messageId: number,
): Promise<boolean> => {
  try {
    return Boolean(await api.messages.get(messageId));
  } catch {
    return false;
  }
};

/** The calls opening a message makes; `windows` only to focus a given window. */
export interface OpenApi {
  readonly messageDisplay: Pick<Messenger["messageDisplay"], "open">;
  readonly mailTabs: Pick<Messenger["mailTabs"], "query" | "setSelectedMessages">;
  readonly tabs: Pick<Messenger["tabs"], "update">;
  readonly windows?: Pick<Messenger["windows"], "update">;
}

const openOnItsOwn = (
  api: OpenApi,
  messageId: number,
  location: "tab" | "window",
  windowId: number | null,
): Promise<unknown> =>
  api.messageDisplay.open({
    messageId,
    location,
    active: true,
    ...(location === "tab" && windowId != null ? { windowId } : {}),
  });

/** Show the message in its folder in the (active) mail tab of the given window, or the current one. */
const revealInFolder = async (api: OpenApi, messageId: number, windowId: number | null): Promise<boolean> => {
  const tabs = await api.mailTabs.query(windowId != null ? { windowId } : { currentWindow: true });
  const tab = tabs.find((candidate) => candidate.active) ?? tabs[0];
  if (!tab) return false;
  await api.tabs.update(tab.id, { active: true });
  await api.mailTabs.setSelectedMessages(tab.id, [messageId]);
  return true;
};

const focusWindow = async (api: OpenApi, windowId: number | null): Promise<void> => {
  if (windowId == null) return;
  await api.windows?.update?.(windowId, { focused: true }).catch(() => undefined);
};

/**
 * Open a message. `mode` is "folder" (select it in the mail tab; switches folders),
 * "tab" or "window". `windowId` is the Thunderbird window to use for "folder" and "tab";
 * without it, the current window.
 */
export const openMessage = async (
  api: OpenApi,
  messageId: number,
  mode: OpenMode,
  windowId: number | null = null,
): Promise<void> => {
  const revealed = mode === "folder" && (await revealInFolder(api, messageId, windowId).catch(() => false));
  if (!revealed) await openOnItsOwn(api, messageId, mode === "folder" ? "tab" : mode, windowId);
  if (mode !== "window") await focusWindow(api, windowId);
};
