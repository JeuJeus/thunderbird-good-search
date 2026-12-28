import { test } from "node:test";
import assert from "node:assert/strict";
import { openMessage } from "../../src/background/open.js";

const fakeApi = ({ mailTabs = [{ id: 7, active: true }], failSelect = false } = {}) => {
  const calls = [];
  return {
    calls,
    mailTabs: {
      query: async (q) => (calls.push(["mailTabs.query", q]), mailTabs),
      setSelectedMessages: async (tabId, ids) => {
        calls.push(["setSelectedMessages", tabId, ids]);
        if (failSelect) throw new Error("nope");
      },
    },
    tabs: { update: async (id, props) => calls.push(["tabs.update", id, props]) },
    messageDisplay: { open: async (props) => calls.push(["messageDisplay.open", props]) },
  };
};

test("'folder' selects the message in the current mail tab", async () => {
  const api = fakeApi();
  await openMessage(api, 42, "folder");
  assert.deepEqual(api.calls, [
    ["mailTabs.query", { currentWindow: true }],
    ["tabs.update", 7, { active: true }],
    ["setSelectedMessages", 7, [42]],
  ]);
});

test("'folder' prefers the active mail tab", async () => {
  const api = fakeApi({
    mailTabs: [
      { id: 1, active: false },
      { id: 2, active: true },
    ],
  });
  await openMessage(api, 42, "folder");
  assert.deepEqual(api.calls.at(-1), ["setSelectedMessages", 2, [42]]);
});

test("'folder' falls back to a tab without a mail tab or when selecting fails", async () => {
  for (const api of [fakeApi({ mailTabs: [] }), fakeApi({ failSelect: true })]) {
    await openMessage(api, 42, "folder");
    assert.deepEqual(api.calls.at(-1), ["messageDisplay.open", { messageId: 42, location: "tab", active: true }]);
  }
});

test("'tab' and 'window' open the message on its own", async () => {
  for (const location of ["tab", "window"]) {
    const api = fakeApi();
    await openMessage(api, 42, location);
    assert.deepEqual(api.calls, [["messageDisplay.open", { messageId: 42, location, active: true }]]);
  }
});

test("with a window id, 'folder' uses that window's mail tab and focuses it", async () => {
  const api = fakeApi();
  api.windows = { update: async (id, props) => api.calls.push(["windows.update", id, props]) };
  await openMessage(api, 42, "folder", 3);
  assert.deepEqual(api.calls, [
    ["mailTabs.query", { windowId: 3 }],
    ["tabs.update", 7, { active: true }],
    ["setSelectedMessages", 7, [42]],
    ["windows.update", 3, { focused: true }],
  ]);
});

test("with a window id, 'tab' opens there; 'window' ignores it", async () => {
  const api = fakeApi();
  api.windows = { update: async (id, props) => api.calls.push(["windows.update", id, props]) };
  await openMessage(api, 42, "tab", 3);
  await openMessage(api, 43, "window", 3);
  assert.deepEqual(api.calls, [
    ["messageDisplay.open", { messageId: 42, location: "tab", active: true, windowId: 3 }],
    ["windows.update", 3, { focused: true }],
    ["messageDisplay.open", { messageId: 43, location: "window", active: true }],
  ]);
});

test("parseOpenRequest accepts only well-formed open messages", async () => {
  const { parseOpenRequest } = await import("../../src/background/open.js");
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
  const { messageExists } = await import("../../src/background/open.js");
  const api = (get) => ({ messages: { get } });
  assert.equal(
    await messageExists(
      api(async () => ({ id: 1 })),
      1,
    ),
    true,
  );
  assert.equal(
    await messageExists(
      api(async () => null),
      1,
    ),
    false,
  );
  assert.equal(
    await messageExists(
      api(async () => Promise.reject(new Error("Message not found: 1"))),
      1,
    ),
    false,
  );
});
