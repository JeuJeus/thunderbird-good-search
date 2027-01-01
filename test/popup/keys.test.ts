import { test } from "node:test";
import assert from "node:assert/strict";
import { actionForKey, isPeekKey, moveSelection, type KeyPress } from "../../src/popup/keys.ts";

const key = (k: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key: k,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

test("arrow keys and emacs/vim-style chords move the selection", () => {
  assert.deepEqual(actionForKey(key("ArrowDown")), { type: "move", delta: 1 });
  assert.deepEqual(actionForKey(key("ArrowUp")), { type: "move", delta: -1 });
  assert.deepEqual(actionForKey(key("n", { ctrlKey: true })), { type: "move", delta: 1 });
  assert.deepEqual(actionForKey(key("p", { ctrlKey: true })), { type: "move", delta: -1 });
  assert.deepEqual(actionForKey(key("j", { ctrlKey: true })), { type: "move", delta: 1 });
  assert.deepEqual(actionForKey(key("k", { ctrlKey: true })), { type: "move", delta: -1 });
  assert.deepEqual(actionForKey(key("PageDown")), { type: "move", delta: 10 });
  assert.deepEqual(actionForKey(key("PageUp")), { type: "move", delta: -10 });
});

test("Enter opens: in its folder, Shift in a tab, Ctrl/Cmd in a window", () => {
  assert.deepEqual(actionForKey(key("Enter")), { type: "open", mode: "folder" });
  assert.deepEqual(actionForKey(key("Enter", { shiftKey: true })), { type: "open", mode: "tab" });
  assert.deepEqual(actionForKey(key("Enter", { ctrlKey: true })), { type: "open", mode: "window" });
  assert.deepEqual(actionForKey(key("Enter", { metaKey: true })), { type: "open", mode: "window" });
});

test("Escape closes", () => {
  assert.deepEqual(actionForKey(key("Escape")), { type: "close" });
});

test("anything else is left to the input", () => {
  assert.equal(actionForKey(key("a")), null);
  assert.equal(actionForKey(key("n")), null);
  assert.equal(actionForKey(key("ArrowLeft")), null);
});

test("moveSelection clamps to the list", () => {
  assert.equal(moveSelection(0, 1, 3), 1);
  assert.equal(moveSelection(2, 1, 3), 2);
  assert.equal(moveSelection(0, -1, 3), 0);
  assert.equal(moveSelection(1, 10, 3), 2);
  assert.equal(moveSelection(0, 1, 0), -1);
});

test("Tab completes; Alt+arrows choose the suggestion", () => {
  assert.deepEqual(actionForKey(key("Tab")), { type: "complete" });
  assert.equal(actionForKey(key("Tab", { shiftKey: true })), null);
  assert.deepEqual(actionForKey(key("ArrowDown", { altKey: true })), { type: "suggestion", delta: 1 });
  assert.deepEqual(actionForKey(key("ArrowUp", { altKey: true })), { type: "suggestion", delta: -1 });
});

test("Enter follows the default open mode; its modifier then shows the folder", () => {
  assert.deepEqual(actionForKey(key("Enter"), "tab"), { type: "open", mode: "tab" });
  assert.deepEqual(actionForKey(key("Enter", { shiftKey: true }), "tab"), { type: "open", mode: "folder" });
  assert.deepEqual(actionForKey(key("Enter", { ctrlKey: true }), "tab"), { type: "open", mode: "window" });
  assert.deepEqual(actionForKey(key("Enter", { ctrlKey: true }), "window"), { type: "open", mode: "folder" });
});

test("Ctrl alone starts a peek; with another key or modifier it does not", () => {
  const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
    key,
    ctrlKey: key === "Control",
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...extra,
  });
  assert.equal(isPeekKey(press("Control")), true);
  assert.equal(isPeekKey(press("Control", { shiftKey: true })), false);
  assert.equal(isPeekKey(press("j", { ctrlKey: true })), false);
  assert.equal(isPeekKey(press("Enter", { ctrlKey: true })), false);
});

test("Alt+S picks the next sort, also where Alt types another character", () => {
  assert.deepEqual(actionForKey(key("s", { altKey: true })), { type: "sort" });
  assert.deepEqual(actionForKey(key("ß", { altKey: true, code: "KeyS" })), { type: "sort" });
  assert.equal(actionForKey(key("s", { altKey: true, shiftKey: true })), null);
  assert.equal(actionForKey(key("r", { altKey: true })), null);
  assert.equal(actionForKey(key("s")), null);
});
