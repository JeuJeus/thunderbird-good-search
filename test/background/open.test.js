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
  const api = fakeApi({ mailTabs: [{ id: 1, active: false }, { id: 2, active: true }] });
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
