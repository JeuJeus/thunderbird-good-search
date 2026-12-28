import { test } from "node:test";
import assert from "node:assert/strict";
import { createOverlay, centeredOver, overlaySize, OVERLAY_LIMITS } from "../../src/background/overlay.js";

const event = () => {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    fire: (...args) => Promise.all(listeners.map((fn) => fn(...args))),
  };
};

const fakeApi = ({ parent = { id: 1, left: 100, top: 50, width: 1200, height: 800 } } = {}) => {
  const calls = [];
  let nextId = 10;
  return {
    calls,
    windows: {
      getLastFocused: async (q) => (calls.push(["getLastFocused", q]), parent),
      create: async (props) => (calls.push(["create", props]), { id: nextId++ }),
      remove: async (id) => calls.push(["remove", id]),
      onRemoved: event(),
      onFocusChanged: event(),
    },
  };
};

test("centeredOver centers within the parent and tolerates missing geometry", () => {
  assert.deepEqual(centeredOver({ left: 100, top: 50, width: 1200, height: 800 }, 600, 400), { left: 400, top: 250 });
  assert.deepEqual(centeredOver(null, 600, 400), {});
  assert.deepEqual(centeredOver({ left: 0, top: 0 }, 600, 400), {});
});

test("toggle opens a popup window centered over the last focused normal window", async () => {
  const api = fakeApi();
  const overlay = createOverlay({ api, url: "moz-ext://x/popup.html", size: () => ({ width: 600, height: 400 }) });
  await overlay.toggle();
  assert.deepEqual(api.calls, [
    ["getLastFocused", { windowTypes: ["normal"] }],
    ["create", { url: "moz-ext://x/popup.html", type: "popup", width: 600, height: 400, left: 400, top: 250 }],
  ]);
  assert.equal(overlay.isOpen(), true);
  assert.equal(overlay.parentWindowId(), 1);
});

test("toggle closes an open overlay; concurrent toggles open only one", async () => {
  const api = fakeApi();
  const overlay = createOverlay({ api, url: "u" });
  await Promise.all([overlay.toggle(), overlay.toggle()]);
  assert.equal(api.calls.filter(([name]) => name === "create").length, 1);
  await overlay.toggle();
  assert.deepEqual(api.calls.at(-1), ["remove", 10]);
  assert.equal(overlay.isOpen(), false);
});

test("closes when focus moves elsewhere, but only after it had focus", async () => {
  const api = fakeApi();
  const overlay = createOverlay({ api, url: "u" });
  overlay.register();
  await overlay.toggle();
  await api.windows.onFocusChanged.fire(1);
  assert.equal(overlay.isOpen(), true);
  await api.windows.onFocusChanged.fire(10);
  await api.windows.onFocusChanged.fire(-1);
  assert.equal(overlay.isOpen(), false);
  assert.deepEqual(api.calls.at(-1), ["remove", 10]);
});

test("forgets the overlay when its window is closed by the user", async () => {
  const api = fakeApi();
  const overlay = createOverlay({ api, url: "u" });
  overlay.register();
  await overlay.toggle();
  await api.windows.onRemoved.fire(10);
  assert.equal(overlay.isOpen(), false);
  await overlay.toggle();
  assert.equal(api.calls.filter(([name]) => name === "create").length, 2);
});

test("overlaySize scales with the parent window within limits", () => {
  const { width, height } = OVERLAY_LIMITS;
  // A large window: a share of it.
  assert.deepEqual(overlaySize({ width: 1600, height: 1000 }), { width: 880, height: 700 });
  // A huge one: capped.
  assert.deepEqual(overlaySize({ width: 3840, height: 2160 }), { width: width.max, height: height.max });
  // A small one, or one of unknown size: the minimum, still bigger than the old 680×540.
  assert.deepEqual(overlaySize({ width: 800, height: 600 }), { width: width.min, height: height.min });
  assert.deepEqual(overlaySize(null), { width: width.min, height: height.min });
  assert.deepEqual(overlaySize({ width: 1600 }), { width: 880, height: height.min });
});

test("the overlay is sized and centered for the window it opens over", async () => {
  const api = fakeApi({ parent: { id: 1, left: 0, top: 0, width: 1600, height: 1000 } });
  await createOverlay({ api, url: "u" }).toggle();
  assert.deepEqual(api.calls.at(-1), [
    "create",
    { url: "u", type: "popup", width: 880, height: 700, left: 360, top: 150 },
  ]);
});
