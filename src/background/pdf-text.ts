// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads the text of PDF attachments with pdf.js, which ships unchanged in
// vendor/pdfjs/ (see scripts/build.sh). pdf.js runs in a worker of its own
// (pdf-worker.ts), started once a PDF is to be read: the background page only
// hands it the bytes and gets plain text back, so parsing never holds it up.
// One PDF is read at a time; a PDF that takes too long is given up on by
// stopping the worker, and the worker is stopped too once no PDF has been
// read for a while.
//
// Only the text layer is read: a scan without one yields "" (no OCR). So does
// a PDF that needs a password, is broken, or takes too long. A worker that
// fails as a whole (pdf.js missing, say) is no answer about the file: the read
// is rejected, so the message is tried again later instead of stored without it.

import type * as PdfJs from "pdfjs-dist";
import { cell } from "../core/cell.ts";
import { createQueue } from "./async.ts";
import type { Log } from "./labels.ts";

/** The parts of pdf.js used here. */
export type PdfJsModule = Pick<typeof PdfJs, "getDocument">;

/** Pages past this are not read: the text kept of a file is short anyway. */
export const MAX_PDF_PAGES = 100;
/** Reading one PDF gives up after this long. */
export const PDF_TIMEOUT_MS = 10_000;
/** The worker is stopped after this long without a PDF to read. */
const WORKER_IDLE_MS = 60_000;

type TextItem = Awaited<ReturnType<PdfJs.PDFPageProxy["getTextContent"]>>["items"][number];

const textOf = (item: TextItem): string => ("str" in item ? item.str + (item.hasEOL ? " " : "") : "");

/** The text of `doc`, page by page, until about `maxLength` characters are there. */
const readPages = async (doc: PdfJs.PDFDocumentProxy, maxLength: number): Promise<string> => {
  const pages = cell<readonly string[]>([]);
  const length = cell(0);
  for (let number = 1; number <= Math.min(doc.numPages, MAX_PDF_PAGES) && length.get() < maxLength; number++) {
    const page = await doc.getPage(number);
    const text = (await page.getTextContent()).items.map(textOf).join("").replace(/\s+/g, " ").trim();
    page.cleanup();
    pages.update((list) => [...list, text]);
    length.update((sum) => sum + text.length + 1);
  }
  return pages.get().filter(Boolean).join(" ").slice(0, maxLength);
};

/**
 * The text of a PDF with `pdfjs`, whitespace collapsed, at most `maxLength`
 * characters; rejects if it cannot be read (no PDF, a password). It runs in the
 * worker, and in tests.
 */
export const extractText = async (pdfjs: PdfJsModule, data: Uint8Array, maxLength: number): Promise<string> => {
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  try {
    return await readPages(await task.promise, maxLength);
  } finally {
    await task.destroy();
  }
};

/** What the background page asks the worker: the text of `data`. */
export interface PdfRequest {
  readonly id: number;
  readonly data: Uint8Array;
  readonly maxLength: number;
}

/** What the worker answers: the text, or why there is none. `failed`: the worker itself failed, not the file. */
export type PdfReply =
  | { readonly id: number; readonly text: string }
  | { readonly id: number; readonly error: string; readonly failed?: true };

/** The parts of a Worker used here; tests stand in for it. */
export interface PdfWorker {
  readonly postMessage: (request: PdfRequest, transfer: Transferable[]) => void;
  readonly addEventListener: (type: "message" | "error", listener: (event: Event) => void) => void;
  readonly terminate: () => void;
}

export interface PdfReader {
  /**
   * The text of a PDF, whitespace collapsed, at most `maxLength` characters; ""
   * if there is none to read. Rejects if the worker failed as a whole.
   */
  readonly text: (data: Uint8Array, maxLength: number) => Promise<string>;
}

export interface PdfReaderOptions {
  /** Starts a worker running pdf-worker.ts. */
  readonly spawn: () => PdfWorker;
  readonly timeoutMs?: number;
  readonly idleMs?: number;
  readonly log?: Log;
}

/** Starts the add-on's PDF worker. */
export const spawnPdfWorker = (getURL: (path: string) => string) => (): PdfWorker =>
  new Worker(getURL("background/pdf-worker.js"), { type: "module" });

const isReply = (value: unknown): value is PdfReply =>
  typeof value === "object" && value !== null && typeof (value as { readonly id?: unknown }).id === "number";

export const createPdfReader = ({
  spawn,
  timeoutMs = PDF_TIMEOUT_MS,
  idleMs = WORKER_IDLE_MS,
  log = console.warn,
}: PdfReaderOptions): PdfReader => {
  const queue = createQueue();
  const worker = cell<PdfWorker | null>(null);
  const idleTimer = cell<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nextId = cell(0);
  // The request under way: its id, and how to settle it.
  const pending = cell<{ readonly id: number; readonly settle: (reply: PdfReply) => void } | null>(null);

  const stop = (): void => {
    worker.get()?.terminate();
    worker.set(null);
  };

  const settle = (reply: PdfReply): void => {
    const current = pending.get();
    if (current?.id !== reply.id) return;
    pending.set(null);
    current.settle(reply);
  };

  const started = (): PdfWorker => {
    const running = worker.get();
    if (running) return running;
    const spawned = spawn();
    spawned.addEventListener("message", (event) => {
      const { data } = event as MessageEvent<unknown>;
      if (isReply(data)) settle(data);
    });
    // The worker failed as a whole (e.g. it could not load): whatever it was reading fails too.
    spawned.addEventListener("error", () => {
      const current = pending.get();
      stop();
      if (current) settle({ id: current.id, error: "the PDF worker failed", failed: true });
    });
    worker.set(spawned);
    return spawned;
  };

  const ask = (data: Uint8Array, maxLength: number): Promise<PdfReply> =>
    new Promise((resolve) => {
      const id = nextId.get();
      nextId.set(id + 1);
      const timer = setTimeout(() => {
        // A worker stuck on a file would hold up every PDF after it.
        stop();
        settle({ id, error: `no answer after ${timeoutMs} ms` });
      }, timeoutMs);
      pending.set({
        id,
        settle: (reply) => {
          clearTimeout(timer);
          resolve(reply);
        },
      });
      // The worker takes over the buffer it is sent: send it a copy.
      const copy = data.slice();
      started().postMessage({ id, data: copy, maxLength }, [copy.buffer]);
    });

  const readOne = async (data: Uint8Array, maxLength: number): Promise<string> => {
    clearTimeout(idleTimer.get());
    const reply = await ask(data, maxLength);
    idleTimer.set(setTimeout(stop, idleMs));
    if ("text" in reply) return reply.text;
    if (reply.failed) throw new Error(reply.error);
    log("[good-search] could not read a PDF attachment:", reply.error);
    return "";
  };

  return {
    text: (data, maxLength) => queue(() => readOne(data, maxLength)),
  };
};
