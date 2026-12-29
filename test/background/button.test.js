import { test } from "node:test";
import assert from "node:assert/strict";
import { buttonFor, createButton, drawIcon, iconLabel } from "../../src/background/button.js";

const ready = { state: "ready", messages: 1234, foldersDone: 4, foldersTotal: 4 };

test("loading the index: an empty blue ring", () => {
  const { ring, title } = buttonFor({ ...ready, state: "loading" });
  assert.deepEqual(ring, { color: "#0a84ff", fraction: null });
  assert.equal(title, "Good Search\nLoading the index…");
});

test("crawling folders: a blue ring filled by the share of folders, details in the tooltip", () => {
  const { ring, title } = buttonFor({ state: "indexing", messages: 500, foldersDone: 1, foldersTotal: 4 });
  assert.deepEqual(ring, { color: "#0a84ff", fraction: 0.25 });
  assert.equal(title, "Good Search\nIndexing folders: 1 of 4 (25%)\n500 messages");
});

test("reading message text: a grey ring, never full before done", () => {
  const { ring, title } = buttonFor({ ...ready, text: { state: "indexing", done: 999, total: 1000 } });
  assert.deepEqual(ring, { color: "#6b6a72", fraction: 0.99 });
  assert.equal(title, "Good Search\n1,234 messages\nReading message text: 999 of 1,000 (99%)");
  assert.deepEqual(buttonFor({ ...ready, text: { state: "loading", done: 10, total: 0 } }).ring, {
    color: "#6b6a72",
    fraction: null,
  });
});

test("once everything is indexed: the plain icon, the counts in the tooltip", () => {
  const { ring, title } = buttonFor({ ...ready, text: { state: "ready", done: 1200, total: 1234 } });
  assert.equal(ring, null);
  assert.equal(title, "Good Search\n1,234 messages\nMessage text read: 1,200 of 1,234");
});

const fakeCanvas = (drawn) => (size) => ({
  getContext: () => ({
    clearRect() {},
    beginPath() {},
    arc: (...args) => drawn.push(["arc", size, ...args]),
    stroke() {},
    fill() {},
    fillText: (...args) => drawn.push(["text", ...args]),
    getImageData: () => `image ${size}`,
  }),
});

test("drawIcon draws the progress arc from the top, clockwise, and the percentage inside", () => {
  const drawn = [];
  drawIcon(fakeCanvas(drawn)(32).getContext(), 32, { color: "#000", fraction: 0.42 });
  const [, progress, , label] = drawn;
  assert.deepEqual(progress.slice(5), [-Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * 0.42]);
  assert.equal(label[1], "42");
});

test("iconLabel: whole percent, never 100 before done; an ellipsis while loading", () => {
  assert.equal(iconLabel({ fraction: 0.057 }), "5");
  assert.equal(iconLabel({ fraction: 0.99 }), "99");
  assert.equal(iconLabel({ fraction: null }), "…");
});

test("createButton redraws the icon only when the ring changes by a percent, and back to plain when done", async () => {
  const calls = [];
  const api = {
    action: {
      setIcon: async (details) => calls.push(["icon", details.path ?? Object.keys(details.imageData)]),
      setTitle: async ({ title }) => calls.push(["title", title.split("\n")[1]]),
    },
  };
  let status = { state: "indexing", messages: 0, foldersDone: 0, foldersTotal: 1000 };
  const button = createButton({ api, status: () => status, throttleMs: 5, createCanvas: fakeCanvas([]) });
  await button.flush();
  assert.deepEqual(calls, [
    ["icon", ["16", "32"]],
    ["title", "Indexing folders: 0 of 1,000 (0%)"],
  ]);

  status = { ...status, foldersDone: 1 }; // still 0%: the icon stays
  await button.flush();
  assert.equal(calls.length, 3);
  assert.equal(calls[2][0], "title");

  status = { ...ready };
  button.update();
  button.update();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.slice(3), [
    ["icon", "icons/icon.svg"],
    ["title", "1,234 messages"],
  ]);
});
