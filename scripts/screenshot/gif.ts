// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Records the README GIF: drives the popup page that take.sh serves (mock.ts
// over data.ts, with ?gif) in headless Chromium through the DevTools protocol,
// takes a frame after every step, and lets ffmpeg turn the frames into a GIF.
//
//   node gif.ts <chrome> <url> <out.gif> <light|dark>

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [chrome, url, out, theme] = process.argv.slice(2);
if (!chrome || !url || !out || (theme !== "light" && theme !== "dark")) {
  throw new Error("usage: node gif.ts <chrome> <url> <out.gif> <light|dark>");
}

// The screenshot's size and scale (take.sh): 1200x615 frames.
const WIDTH = 800;
const HEIGHT = 410;
const SCALE = 1.5;

// How long a frame shows, in ms: after a typed key, a glance, a look, time to read.
const KEY_MS = 120;
const GLANCE_MS = 600;
const LOOK_MS = 1400;
const READ_MS = 2400;
/** Time after a key for the popup to search and render. */
const SETTLE_MS = 120;
/** Time to hold Ctrl: the preview opens after 250 ms (popup.ts). */
const PEEK_MS = 400;
const LOAD_MS = 500;

// --- Chromium over the DevTools protocol ------------------------------------

// A profile of its own, as remote debugging requires. A snap Chromium has its own /tmp:
// the profile is then there, and the port is read from what Chromium prints.
const profile = mkdtempSync(join(tmpdir(), "good-search-gif-"));
const browser = spawn(
  chrome,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--lang=en-US",
    "--hide-scrollbars",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

/** The port Chromium picked, from "DevTools listening on ws://127.0.0.1:<port>/…" on stderr. */
const port = await new Promise<string>((resolve, reject) => {
  let printed = "";
  browser.stderr.on("data", (chunk: Buffer) => {
    printed += chunk.toString();
    const found = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(printed);
    if (found?.[1]) resolve(found[1]);
  });
  browser.on("exit", () => {
    reject(new Error(`Chromium did not start:\n${printed}`));
  });
});

const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as readonly {
  readonly type: string;
  readonly webSocketDebuggerUrl: string;
}[];
const page = targets.find(({ type }) => type === "page");
if (!page) throw new Error("no page in Chromium");

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve);
  socket.addEventListener("error", reject);
});

interface Reply {
  readonly id?: number;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: { readonly message: string };
}

const pending = new Map<number, (reply: Reply) => void>();
const loaded: (() => void)[] = [];
socket.addEventListener("message", ({ data }) => {
  const reply = JSON.parse(String(data)) as Reply;
  if (reply.id !== undefined) pending.get(reply.id)?.(reply);
  if (reply.method === "Page.loadEventFired") {
    loaded.splice(0).forEach((resolve) => {
      resolve();
    });
  }
});

let lastId = 0;
const send = async <T = unknown>(method: string, params: object = {}): Promise<T> => {
  lastId += 1;
  const id = lastId;
  const reply = await new Promise<Reply>((resolve) => {
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  pending.delete(id);
  if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result as T;
};

// --- keys: the popup reads only event.key -----------------------------------

const CONTROL = 2;

const keyEvent = (type: "keyDown" | "keyUp", key: string, modifiers = 0): Promise<unknown> =>
  send("Input.dispatchKeyEvent", {
    type,
    key,
    modifiers,
    // A character key types its character.
    ...(type === "keyDown" && key.length === 1 ? { text: key } : {}),
  });

const press = async (key: string): Promise<void> => {
  await keyEvent("keyDown", key);
  await keyEvent("keyUp", key);
  await sleep(SETTLE_MS);
};

// --- frames -----------------------------------------------------------------

const frames = mkdtempSync(join(tmpdir(), "good-search-frames-"));
const shown: { readonly file: string; readonly ms: number }[] = [];

/** Take a frame, shown for `ms`. */
const frame = async (ms: number): Promise<void> => {
  const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
  const file = join(frames, `${String(shown.length)}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  shown.push({ file, ms });
};

/** Type `text` key by key, a frame after each. */
const type = async (text: string): Promise<void> => {
  for (const char of text) {
    await press(char);
    await frame(KEY_MS);
  }
};

const tap = async (key: string, ms: number): Promise<void> => {
  await press(key);
  await frame(ms);
};

/** Hold Ctrl: the preview of the selected message, with the words found marked. */
const peek = async (ms: number): Promise<void> => {
  await keyEvent("keyDown", "Control", CONTROL);
  await sleep(PEEK_MS);
  await frame(ms);
  await keyEvent("keyUp", "Control");
  await sleep(SETTLE_MS);
};

/** The frames as ffmpeg's concat list; the last duration counts only with the last file listed again. */
const concatList = (): string => {
  const last = shown.at(-1);
  return [
    ...shown.flatMap(({ file, ms }) => [`file '${file}'`, `duration ${String(ms)}ms`]),
    ...(last ? [`file '${last.file}'`] : []),
  ].join("\n");
};

/** One palette for all frames; each frame stores only the rectangle that changed. */
const PALETTE = "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle";

const toGif = (): void => {
  const listFile = join(frames, "frames.txt");
  writeFileSync(listFile, `${concatList()}\n`);
  execFileSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", listFile].concat([
      "-vf",
      PALETTE,
      "-fps_mode",
      "vfr",
      "-loop",
      "0",
      out,
    ]),
    { stdio: "inherit" },
  );
};

// --- the story --------------------------------------------------------------

try {
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: SCALE,
    mobile: false,
  });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await new Promise<void>((resolve) => {
    loaded.push(resolve);
    void send("Page.navigate", { url });
  });
  await sleep(LOAD_MS);
  // No caret: it would blink on and off between frames.
  await send("Runtime.evaluate", {
    expression: "document.head.insertAdjacentHTML('beforeend', '<style>input { caret-color: transparent }</style>')",
  });

  await frame(LOOK_MS); // An empty box, and starting points.
  await type("clock");
  await frame(LOOK_MS); // Results for "clock" across the accounts, with snippets.
  await type(" from:em");
  await frame(LOOK_MS); // Senders matching "em".
  await tap("Tab", LOOK_MS); // Only Dr. Emmett Brown's mail.
  await tap("ArrowDown", GLANCE_MS);
  await tap("ArrowDown", GLANCE_MS);
  await peek(READ_MS);
  await frame(GLANCE_MS);
  await tap("Enter", READ_MS); // Opened.
  toGif();
  console.log(out);
} finally {
  socket.close();
  const exited = new Promise((resolve) => browser.once("exit", resolve));
  browser.kill();
  await exited;
  rmSync(frames, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}
