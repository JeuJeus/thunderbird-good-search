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
 * A stand-in for the worker, running extractText here. Files whose text starts
 * with "hang" never get an answer; "crash" fails the worker as a whole.
 */
const fakeWorkers = () => {
  const spawned = cell(0);
  const terminated = cell(0);
  const sent = cell<readonly PdfRequest[]>([]);
  const spawn = (): PdfWorker => {
    spawned.update((n) => n + 1);
    const listeners = cell<Readonly<Record<string, (event: Event) => void>>>({});
    const alive = cell(true);
    const emit = (type: string, event: Event): void => {
      if (alive.get()) listeners.get()[type]?.(event);
    };
    const answer = (data: unknown): void => {
      emit("message", new MessageEvent("message", { data }));
    };
    return {
      addEventListener: (type, listener) => {
        listeners.update((all) => ({ ...all, [type]: listener }));
      },
      terminate: () => {
        alive.set(false);
        terminated.update((n) => n + 1);
      },
      postMessage: (request) => {
        sent.update((list) => [...list, request]);
        const content = new TextDecoder().decode(request.data);
        if (content.startsWith("hang")) return;
        if (content.startsWith("crash")) {
          setTimeout(() => {
            emit("error", new Event("error"));
          }, 0);
          return;
        }
        extractText(pdfjs, request.data, request.maxLength).then(
          (text) => {
            answer({ id: request.id, text });
          },
          (error: unknown) => {
            answer({ id: request.id, error: String(error) });
          },
        );
      },
    };
  };
  return { spawn, spawned, terminated, sent };
};

const reader = (workers: ReturnType<typeof fakeWorkers>, options: Partial<PdfReaderOptions> = {}) =>
  createPdfReader({ spawn: workers.spawn, idleMs: 1000, log: quiet, ...options });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("the worker is started for the first PDF and answers with its text; the caller keeps its bytes", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers);
  assert.equal(workers.spawned.get(), 0, "not before a PDF is read");
  const data = makePdf(["Radon Regard"]);
  assert.equal(await pdf.text(data, 1000), "Radon Regard");
  assert.equal(await pdf.text(makePdf(["two"]), 1000), "two");
  assert.equal(workers.spawned.get(), 1);
  assert.notEqual(workers.sent.get()[0]?.data, data, "the worker gets a copy");
});

test("a file that cannot be read yields no text, and the next one is read", async () => {
  const pdf = reader(fakeWorkers());
  assert.equal(await pdf.text(bytes("not a pdf"), 1000), "");
  assert.equal(await pdf.text(makePdf(["still works"]), 1000), "still works");
});

test("a PDF that takes too long stops the worker; the next one gets a new one", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { timeoutMs: 50 });
  const [first, second] = await Promise.all([pdf.text(bytes("hang"), 1000), pdf.text(makePdf(["second"]), 1000)]);
  assert.equal(first, "");
  assert.equal(second, "second");
  assert.equal(workers.spawned.get(), 2);
  assert.equal(workers.terminated.get(), 1);
});

test("a worker that fails as a whole rejects the PDF it was reading, and is replaced", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { timeoutMs: 5000 });
  await assert.rejects(pdf.text(bytes("crash"), 1000), /worker failed/);
  assert.equal(await pdf.text(makePdf(["after"]), 1000), "after");
  assert.equal(workers.spawned.get(), 2);
});

test("PDFs are read one at a time, and the worker is stopped once idle", async () => {
  const workers = fakeWorkers();
  const pdf = reader(workers, { idleMs: 20 });
  const reads = Promise.all([pdf.text(makePdf(["a"]), 1000), pdf.text(makePdf(["b"]), 1000)]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(workers.sent.get().length, 1, "the second waits for the first");
  assert.deepEqual(await reads, ["a", "b"]);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(workers.terminated.get(), 1);
});
