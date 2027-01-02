import { test } from "node:test";
import assert from "node:assert/strict";
import { cell } from "../../src/core/cell.ts";
import {
  createPdfReader,
  extractText,
  MAX_PDF_PAGES,
  type PdfJsModule,
  type PdfReaderOptions,
  type PdfRequest,
  type PdfWorker,
} from "../../src/background/pdf-text.ts";
import { makePdf } from "../fakes/pdf.ts";

const quiet = (): void => undefined;
// The build of pdf.js made for Node; the add-on ships the one for browsers.
const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as PdfJsModule;
const textOf = (pages: readonly string[], maxLength = 1000): Promise<string> =>
  extractText(pdfjs, makePdf(pages), maxLength);

test("reads the text of every page, whitespace collapsed", async () => {
  assert.equal(await textOf(["Your   Radon Regard", "Invoice 2026"]), "Your Radon Regard Invoice 2026");
});

test("stops reading pages once enough text is there, and cuts it", async () => {
  const pages = Array.from({ length: 5 }, (_, i) => `page${i} ${"x".repeat(20)}`);
  assert.equal(await textOf(pages, 30), `page0 ${"x".repeat(20)} pag`);
});

test("reads no more than the first pages of a long PDF", async () => {
  const pages = Array.from({ length: MAX_PDF_PAGES + 2 }, (_, i) => `p${i}`);
  const words = (await textOf(pages, 100_000)).split(" ");
  assert.equal(words.length, MAX_PDF_PAGES);
  assert.equal(words.at(-1), `p${MAX_PDF_PAGES - 1}`);
});

test("a PDF without text has none; a file that is no PDF is refused", async () => {
  assert.equal(await textOf([""]), "");
  await assert.rejects(extractText(pdfjs, new TextEncoder().encode("not a pdf"), 1000), /Invalid PDF/);
});

/**
 * A stand-in for the worker, answering with a file's bytes as its text. It is
 * ready after `startMs`. Files starting with "hang" never get an answer;
 * "crash" fails the worker as a whole.
 */
const fakeWorkers = ({ startMs = 0 }: { readonly startMs?: number } = {}) => {
  const spawned = cell(0);
  const terminated = cell(0);
  const sent = cell<readonly PdfRequest[]>([]);
  const crashers = cell<readonly (() => void)[]>([]);
  const spawn = (): PdfWorker => {
    spawned.update((n) => n + 1);
    const listeners = cell<Readonly<Record<string, (event: Event) => void>>>({});
    const alive = cell(true);
    const emit = (type: string, event: Event): void => {
      if (alive.get()) listeners.get()[type]?.(event);
    };
    const post = (data: unknown): void => {
      setTimeout(() => {
        emit("message", new MessageEvent("message", { data }));
      }, 0);
    };
    const crash = (): void => {
      emit("error", new Event("error"));
    };
    crashers.update((list) => [...list, crash]);
    setTimeout(() => {
      post({ ready: true });
    }, startMs);
    return {
      addEventListener: (type, listener) => {
        listeners.update((all) => ({ ...all, [type]: listener }));
      },
      terminate: () => {
        alive.set(false);
        terminated.update((n) => n + 1);
      },
      postMessage: ({ id, data, maxLength }) => {
        sent.update((list) => [...list, { id, data, maxLength }]);
        const content = new TextDecoder().decode(data);
        if (content.startsWith("hang")) return;
        if (content.startsWith("crash")) setTimeout(crash, 0);
        else if (content.startsWith("bad")) post({ id, error: "InvalidPDFException" });
        else post({ id, text: content.slice(0, maxLength) });
      },
    };
  };
  /** Fail the newest worker, e.g. while it waits for work. */
  const crashLatest = (): void => {
    crashers.get().at(-1)?.();
  };
  return { spawn, spawned, terminated, sent, crashLatest };
};

const reader = (workers: ReturnType<typeof fakeWorkers>, options: Partial<PdfReaderOptions> = {}) =>
  createPdfReader({ spawn: workers.spawn, idleMs: 1000, log: quiet, ...options });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

test("the worker is started for the first PDF and answers with its text; the caller keeps its bytes", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers);
  assert.equal(workers.spawned.get(), 0, "not before a PDF is read");
  const data = bytes("Radon Regard");
  assert.equal(await pdf.text(data, 1000), "Radon Regard");
  assert.equal(await pdf.text(bytes("two"), 3), "two");
  assert.equal(workers.spawned.get(), 1);
  assert.notEqual(workers.sent.get()[0]?.data, data, "the worker gets a copy");
  assert.equal(data.byteLength, 12);
});

test("a file that cannot be read yields no text, and the next one is read", async () => {
  const pdf = reader(fakeWorkers());
  assert.equal(await pdf.text(bytes("bad"), 1000), "");
  assert.equal(await pdf.text(bytes("still works"), 1000), "still works");
});

test("a PDF that takes too long stops the worker; the next one gets a new one", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { timeoutMs: 50 });
  const [first, second] = await Promise.all([pdf.text(bytes("hang"), 1000), pdf.text(bytes("second"), 1000)]);
  assert.equal(first, "");
  assert.equal(second, "second");
  assert.equal(workers.spawned.get(), 2);
  assert.equal(workers.terminated.get(), 1);
});

test("the time a PDF is given starts once the worker is ready", async () => {
  const pdf = reader(fakeWorkers({ startMs: 80 }), { timeoutMs: 40 });
  assert.equal(await pdf.text(bytes("slow start"), 1000), "slow start");
});

test("a worker that fails as a whole rejects the PDF it was reading, and is replaced", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { timeoutMs: 5000 });
  await assert.rejects(pdf.text(bytes("crash"), 1000), /worker failed/);
  assert.equal(await pdf.text(bytes("after"), 1000), "after");
  assert.equal(workers.spawned.get(), 2);
});

test("a worker that fails while waiting for work is replaced for the next PDF", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers);
  assert.equal(await pdf.text(bytes("one"), 1000), "one");
  workers.crashLatest();
  assert.equal(await pdf.text(bytes("two"), 1000), "two");
  assert.equal(workers.spawned.get(), 2);
});

test("a PDF whose reader gave up before its turn is not sent to the worker", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { timeoutMs: 60 });
  const cancel = new AbortController();
  const first = pdf.text(bytes("hang"), 1000);
  const second = pdf.text(bytes("never sent"), 1000, cancel.signal);
  cancel.abort(new Error("gave up"));
  await assert.rejects(second, /gave up/);
  assert.equal(await first, "");
  assert.deepEqual(
    workers.sent.get().map(({ data }) => new TextDecoder().decode(data)),
    ["hang"],
  );
});

test("PDFs are read one at a time, and the worker is stopped once idle", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { idleMs: 20, timeoutMs: 30 });
  const reads = Promise.all([pdf.text(bytes("hang"), 1000), pdf.text(bytes("b"), 1000)]);
  await sleep(10);
  assert.equal(workers.sent.get().length, 1, "the second waits for the first");
  assert.deepEqual(await reads, ["", "b"]);
  const stopped = workers.terminated.get();
  await sleep(40);
  assert.equal(workers.terminated.get(), stopped + 1);
});
