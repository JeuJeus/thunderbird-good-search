import { test } from "node:test";
import assert from "node:assert/strict";
import { openMessage, parseOpenRequest, messageExists, type OpenApi } from "../../src/background/open.ts";
import type { OpenMode } from "../../src/core/settings.ts";
import type { MailTab, MessageHeader } from "../../src/thunderbird.ts";
import { recorder } from "../fakes/recorder.ts";

const fakeApi = ({
  mailTabs = [{ id: 7, active: true }],
  failSelect = false,
  withWindows = false,
}: { readonly mailTabs?: readonly MailTab[]; readonly failSelect?: boolean; readonly withWindows?: boolean } = {}) => {
  const calls = recorder<readonly unknown[]>();
  const api: OpenApi = {
    mailTabs: {
      query: (query) => {
        calls.add(["mailTabs.query", query]);
        return Promise.resolve(mailTabs);
      },
      setSelectedMessages: (tabId, ids) => {
        calls.add(["setSelectedMessages", tabId, ids]);
        return failSelect ? Promise.reject(new Error("nope")) : Promise.resolve();
      },
    },
    tabs: {
      update: (id, props) => {
        calls.add(["tabs.update", id, props]);
        return Promise.resolve();
      },
    },
    messageDisplay: {
      open: (props) => {
        calls.add(["messageDisplay.open", props]);
        return Promise.resolve();
      },
    },
    ...(withWindows
      ? {
          windows: {
            update: (id: number, props: { readonly focused: boolean }) => {
              calls.add(["windows.update", id, props]);
              return Promise.resolve();
            },
          },
        }
      : {}),
  };
  return { api, calls: () => calls.all() };
};

test("'folder' selects the message in the current mail tab", async () => {
  const { api, calls } = fakeApi();
  await openMessage(api, 42, "folder");
  assert.deepEqual(calls(), [
    ["mailTabs.query", { currentWindow: true }],
    ["tabs.update", 7, { active: true }],
    ["setSelectedMessages", 7, [42]],
  ]);
});

test("'folder' prefers the active mail tab", async () => {
  const { api, calls } = fakeApi({
    mailTabs: [
      { id: 1, active: false },
      { id: 2, active: true },
    ],
  });
  await openMessage(api, 42, "folder");
  assert.deepEqual(calls().at(-1), ["setSelectedMessages", 2, [42]]);
});

test("'folder' falls back to a tab without a mail tab or when selecting fails", async () => {
  for (const { api, calls } of [fakeApi({ mailTabs: [] }), fakeApi({ failSelect: true })]) {
    await openMessage(api, 42, "folder");
    assert.deepEqual(calls().at(-1), ["messageDisplay.open", { messageId: 42, location: "tab", active: true }]);
  }
});

test("'tab' and 'window' open the message on its own", async () => {
  const locations: readonly OpenMode[] = ["tab", "window"];
  for (const location of locations) {
    const { api, calls } = fakeApi();
    await openMessage(api, 42, location);
    assert.deepEqual(calls(), [["messageDisplay.open", { messageId: 42, location, active: true }]]);
  }
});

test("with a window id, 'folder' uses that window's mail tab and focuses it", async () => {
  const { api, calls } = fakeApi({ withWindows: true });
  await openMessage(api, 42, "folder", 3);
  assert.deepEqual(calls(), [
    ["mailTabs.query", { windowId: 3 }],
    ["tabs.update", 7, { active: true }],
    ["setSelectedMessages", 7, [42]],
    ["windows.update", 3, { focused: true }],
  ]);
});

test("with a window id, 'tab' opens there; 'window' ignores it", async () => {
  const { api, calls } = fakeApi({ withWindows: true });
  await openMessage(api, 42, "tab", 3);
  await openMessage(api, 43, "window", 3);
  assert.deepEqual(calls(), [
    ["messageDisplay.open", { messageId: 42, location: "tab", active: true, windowId: 3 }],
    ["windows.update", 3, { focused: true }],
    ["messageDisplay.open", { messageId: 43, location: "window", active: true }],
  ]);
});

test("parseOpenRequest accepts only well-formed open messages", () => {
  assert.deepEqual(parseOpenRequest({ type: "open", id: 4, mode: "tab" }), { id: 4, mode: "tab" });
  for (const bad of [
    null,
    {},
    { type: "close" },
    { type: "open", id: "4", mode: "tab" },
    { type: "open", id: 4, mode: "popup" },
    { type: "open", id: 1.5, mode: "folder" },
  ]) {
    assert.equal(parseOpenRequest(bad), null, JSON.stringify(bad));
  }
});

test("messageExists asks Thunderbird for the message; an error or nothing means gone", async () => {
  const api = (get: (id: number) => Promise<MessageHeader | null>) => ({ messages: { get } });
  assert.equal(
    await messageExists(
      api(() => Promise.resolve({ id: 1 })),
      1,
    ),
    true,
  );
  assert.equal(
    await messageExists(
      api(() => Promise.resolve(null)),
      1,
    ),
    false,
  );
  assert.equal(
    await messageExists(
      api(() => Promise.reject(new Error("Message not found: 1"))),
      1,
    ),
    false,
  );
});
