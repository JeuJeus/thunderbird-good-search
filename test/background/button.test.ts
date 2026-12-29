import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buttonFor,
  createButton,
  drawIcon,
  iconLabel,
  type IconCanvas,
  type IconContext,
} from "../../src/background/button.ts";
import { cell } from "../../src/core/cell.ts";
import type { Status } from "../../src/protocol.ts";
import type { ImageDataSet } from "../../src/thunderbird.ts";
import { must } from "../fakes/records.ts";
import { recorder, type Recorder } from "../fakes/recorder.ts";

const ready: Status = { state: "ready", messages: 1234, foldersDone: 4, foldersTotal: 4 };

test("loading the index: an empty blue ring", () => {
  const { ring, title } = buttonFor({ ...ready, state: "loading" });
  assert.deepEqual(ring, { color: "#0a84ff", fraction: null });
  assert.equal(title, "Good Search\nLoading the index…");
});

test("crawling folders: a blue ring filled by the share of folders, details in the tooltip", () => {
  const { ring, title } = buttonFor({
    state: "indexing",
    messages: 500,
    foldersDone: 1,
    foldersTotal: 4,
  } satisfies Status);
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

const nothing = (): void => undefined;
const image = (size: number): ImageData =>
  ({ width: size, height: size, data: new Uint8ClampedArray(0), colorSpace: "srgb" }) as unknown as ImageData;

/** A canvas that records the arcs and text drawn on it. */
const fakeCanvas =
  (drawn: Recorder<readonly unknown[]>) =>
  (size: number): IconCanvas => ({
    getContext: (): IconContext => ({
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      globalAlpha: 1,
      textAlign: "start",
      textBaseline: "alphabetic",
      font: "",
      clearRect: nothing,
      beginPath: nothing,
      arc: (...args) => {
        drawn.add(["arc", size, ...args]);
      },
      stroke: nothing,
      fill: nothing,
      fillText: (...args) => {
        drawn.add(["text", ...args]);
      },
      getImageData: () => image(size),
    }),
  });

test("drawIcon draws the progress arc from the top, clockwise, and the percentage inside", () => {
  const drawn = recorder<readonly unknown[]>();
  drawIcon(fakeCanvas(drawn)(32), 32, { color: "#000", fraction: 0.42 });
  const [, progress, , label] = drawn.all();
  assert.deepEqual(must(progress).slice(5), [-Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * 0.42]);
  assert.equal(must(label)[1], "42");
});

test("iconLabel: whole percent, never 100 before done; an ellipsis while loading", () => {
  assert.equal(iconLabel({ fraction: 0.057 }), "5");
  assert.equal(iconLabel({ fraction: 0.99 }), "99");
  assert.equal(iconLabel({ fraction: null }), "…");
});

test("createButton redraws the icon only when the ring changes by a percent, and back to plain when done", async () => {
  const calls = recorder<readonly [string, unknown]>();
  const iconOf = (details: { readonly path?: string; readonly imageData?: ImageDataSet }): unknown =>
    details.path ?? Object.keys(details.imageData ?? {});
  const api = {
    action: {
      setIcon: (details: { readonly path?: string; readonly imageData?: ImageDataSet }) => {
        calls.add(["icon", iconOf(details)]);
        return Promise.resolve();
      },
      setTitle: ({ title }: { readonly title: string }) => {
        calls.add(["title", title.split("\n")[1]]);
        return Promise.resolve();
      },
      onClicked: { addListener: nothing },
    },
  };
  const status = cell<Status>({ state: "indexing", messages: 0, foldersDone: 0, foldersTotal: 1000 });
  const button = createButton({
    api,
    status: status.get,
    throttleMs: 5,
    createCanvas: fakeCanvas(recorder()),
  });
  await button.flush();
  assert.deepEqual(calls.all(), [
    ["icon", ["16", "32"]],
    ["title", "Indexing folders: 0 of 1,000 (0%)"],
  ]);

  status.update((current) => ({ ...current, foldersDone: 1 })); // still 0%: the icon stays
  await button.flush();
  assert.equal(calls.all().length, 3);
  assert.equal(must(calls.all()[2])[0], "title");

  status.set(ready);
  button.update();
  button.update();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls.all().slice(3), [
    ["icon", "icons/icon.svg"],
    ["title", "1,234 messages"],
  ]);
});
