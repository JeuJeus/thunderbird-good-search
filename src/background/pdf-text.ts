// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads the text of PDF attachments with pdf.js, which ships unchanged in
// vendor/pdfjs/ (see scripts/vendor.ts). pdf.js runs in a worker of its own
// (pdf-worker.ts), started once a PDF is to be read: the background page only
// hands it the bytes and gets plain text back, so parsing never holds it up.
// One PDF is read at a time; a PDF that takes too long is given up on by
// stopping the worker, and the worker is stopped too once no PDF has been
// read for a while. The time a PDF is given starts once the worker is ready:
// loading pdf.js does not count against the first one.
//
// Only the text layer is read: a scan without one yields "" (no OCR). So does
// a PDF that needs a password, is broken, or takes too long. A worker that
// fails as a whole (pdf.js missing, say) is no answer about the file: the read
// is rejected, and the caller tries again later.

import type * as PdfJs from "pdfjs-dist";
import { cell } from "../core/cell.ts";
import { abortable, createQueue, isTimeout, withTimeout } from "./async.ts";
import type { Log } from "./labels.ts";

/** The parts of pdf.js used here. */
export type PdfJsModule = Pick<typeof PdfJs, "getDocument">;

/** Pages past this are not read: the text kept of a file is short anyway. */
export const MAX_PDF_PAGES = 100;
/** Reading one PDF gives up after this long. */
const PDF_TIMEOUT_MS = 10_000;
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
  // What a PDF can make pdf.js do is kept to reading text, whatever later versions default to.
  const task = pdfjs.getDocument({
    data,
    verbosity: 0,
    enableXfa: false,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
  });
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

/** What the worker says: that it is ready, or the text of a request, or why there is none. */
export type PdfMessage =
  | { readonly ready: true }
  | { readonly id: number; readonly text: string }
  | { readonly id: number; readonly error: string };

type PdfReply = Exclude<PdfMessage, { readonly ready: true }>;

/** The parts of a Worker used here; tests stand in for it. */
export interface PdfWorker {
  readonly postMessage: (request: PdfRequest, transfer: Transferable[]) => void;
  readonly addEventListener: (type: "message" | "error", listener: (event: Event) => void) => void;
  readonly terminate: () => void;
}

export interface PdfReader {
  /**
   * The text of a PDF, whitespace collapsed, at most `maxLength` characters; ""
   * if there is none to read. Rejects if the worker failed as a whole, or if
   * `signal` aborted before the PDF's turn came.
   */
  readonly text: (data: Uint8Array, maxLength: number, signal?: AbortSignal) => Promise<string>;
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

/** A started worker, and when it is ready to read. */
interface Running {
  readonly worker: PdfWorker;
  readonly ready: Promise<void>;
}

/** A request the worker is reading. */
interface Pending {
  readonly id: number;
  readonly resolve: (reply: PdfReply) => void;
  readonly reject: (error: Error) => void;
}

const WORKER_FAILED = "the PDF worker failed";

export const createPdfReader = ({
  spawn,
  timeoutMs = PDF_TIMEOUT_MS,
  idleMs = WORKER_IDLE_MS,
  log = console.warn,
}: PdfReaderOptions): PdfReader => {
  const queue = createQueue();
  const running = cell<Running | null>(null);
  const idleTimer = cell<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nextId = cell(0);
  const pending = cell<Pending | null>(null);

  const stop = (): void => {
    running.get()?.worker.terminate();
    running.set(null);
  };

  const start = (): Running => {
    const worker = spawn();
    const ready = new Promise<void>((resolve, reject) => {
      worker.addEventListener("message", (event) => {
        const data = (event as MessageEvent<PdfMessage>).data;
        if ("ready" in data) resolve();
        else if (data.id === pending.get()?.id) pending.get()?.resolve(data);
      });
      // The worker failed as a whole (e.g. it could not load): whatever it was reading fails too.
      worker.addEventListener("error", () => {
        const current = pending.get();
        stop();
        reject(new Error(WORKER_FAILED));
        current?.reject(new Error(WORKER_FAILED));
      });
    });
    ready.catch(() => undefined);
    const started = { worker, ready };
    running.set(started);
    return started;
  };

  /** The worker's reply for `data`: it has `timeoutMs` once it is ready. */
  const ask = async (data: Uint8Array, maxLength: number, signal: AbortSignal | undefined): Promise<PdfReply> => {
    const { worker, ready } = running.get() ?? start();
    await abortable(ready, signal);
    const id = nextId.get();
    nextId.set(id + 1);
    const reply = new Promise<PdfReply>((resolve, reject) => {
      pending.set({ id, resolve, reject });
    });
    // The worker takes over the buffer it is sent: send it a copy.
    const copy = data.slice();
    worker.postMessage({ id, data: copy, maxLength }, [copy.buffer]);
    try {
      return await withTimeout(reply, timeoutMs);
    } catch (error) {
      if (!isTimeout(error)) throw error;
      // A worker stuck on a file would hold up every PDF after it.
      stop();
      return { id, error: String(error) };
    } finally {
      pending.set(null);
    }
  };

  const readOne = async (data: Uint8Array, maxLength: number, signal: AbortSignal | undefined): Promise<string> => {
    signal?.throwIfAborted();
    clearTimeout(idleTimer.get());
    try {
      const reply = await ask(data, maxLength, signal);
      if ("text" in reply) return reply.text;
      log("[good-search] could not read a PDF attachment:", reply.error);
      return "";
    } finally {
      idleTimer.set(setTimeout(stop, idleMs));
    }
  };

  return {
    text: (data, maxLength, signal) => queue(() => readOne(data, maxLength, signal)),
  };
};
