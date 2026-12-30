// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A minimal client for Marionette, the remote-control protocol built into
// Thunderbird (start it with --marionette and system access, see thunderbird.ts). It only
// runs scripts in chrome scope, Thunderbird's own privileged JavaScript: enough
// to install the add-on, press keys and read what the windows show.
//
// Messages are `<byte length>:<json>`; a command is [0, id, name, params], its
// answer [1, id, error, result].

import { connect, type Socket } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

const CONNECT_ATTEMPTS = 120;
const CONNECT_RETRY_MS = 500;
const SCRIPT_TIMEOUT_MS = 120_000;
const COMMAND = 0;
const ANSWER = 1;

export interface Marionette {
  /**
   * Run the body of an async function in chrome scope and return what it
   * returns (JSON-serializable). `args` are its `arguments`.
   */
  readonly run: <T>(body: string, ...args: readonly unknown[]) => Promise<T>;
  /** Quit Thunderbird. */
  readonly quit: () => Promise<void>;
}

type Answer = readonly [number, number, { readonly error: string; readonly message: string } | null, unknown];

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

const open = async (port: number): Promise<Socket> => {
  for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt++) {
    const socket = await new Promise<Socket | null>((resolve) => {
      const candidate = connect(port, "127.0.0.1");
      candidate.once("connect", () => {
        resolve(candidate);
      });
      candidate.once("error", () => {
        resolve(null);
      });
    });
    if (socket) return socket;
    await sleep(CONNECT_RETRY_MS);
  }
  throw new Error(`Marionette did not answer on port ${port}`);
};

/** Wrap a function body so its result, or its error with stack, reaches the callback Marionette passes last. */
const asyncScript = (body: string): string =>
  `const done = arguments[arguments.length - 1];
   (async () => { ${body} })().then(done, (e) => done({ __error: String(e) + "\\n" + (e?.stack ?? "") }));`;

const isScriptError = (value: unknown): value is { readonly __error: string } =>
  typeof value === "object" && value !== null && "__error" in value;

/** Connect to Thunderbird's Marionette on `port`, start a session and switch to chrome scope. */
export const connectMarionette = async (port: number): Promise<Marionette> => {
  const socket = await open(port);
  const pending = new Map<number, Pending>();
  let buffer = Buffer.alloc(0);
  let lastId = 0;
  let greeted: (() => void) | null = null;
  const greeting = new Promise<void>((resolve) => {
    greeted = resolve;
  });

  const receive = (message: unknown): void => {
    if (!Array.isArray(message)) {
      greeted?.();
      return;
    }
    const [kind, id, error, result] = message as unknown as Answer;
    const waiting = pending.get(id);
    if (kind !== ANSWER || !waiting) return;
    pending.delete(id);
    if (error) waiting.reject(new Error(`${error.error}: ${error.message}`));
    else waiting.resolve(result);
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const colon = buffer.indexOf(":");
      if (colon < 0) return;
      const length = Number(buffer.subarray(0, colon).toString());
      if (buffer.length < colon + 1 + length) return;
      receive(JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString("utf8")));
      buffer = buffer.subarray(colon + 1 + length);
    }
  });
  socket.on("close", () => {
    for (const { reject } of pending.values()) reject(new Error("Thunderbird closed the Marionette connection"));
    pending.clear();
  });

  const command = (name: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> => {
    lastId++;
    const id = lastId;
    const data = Buffer.from(JSON.stringify([COMMAND, id, name, params]), "utf8");
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.write(`${data.length}:`);
      socket.write(data);
    });
  };

  await greeting;
  await command("WebDriver:NewSession", { capabilities: {} });
  await command("Marionette:SetContext", { value: "chrome" });
  await command("WebDriver:SetTimeouts", { script: SCRIPT_TIMEOUT_MS });

  return {
    run: async <T>(body: string, ...args: readonly unknown[]): Promise<T> => {
      const answer = (await command("WebDriver:ExecuteAsyncScript", { script: asyncScript(body), args })) as {
        readonly value: unknown;
      };
      if (isScriptError(answer.value)) throw new Error(answer.value.__error);
      return answer.value as T;
    },
    quit: async () => {
      await command("Marionette:Quit", { flags: ["eForceQuit"] }).catch(() => undefined);
      socket.destroy();
    },
  };
};
