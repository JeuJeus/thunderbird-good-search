// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The worker that reads PDFs for pdf-text.ts: it gets a file's bytes and
// answers with its text. pdf.js runs all of itself in here, its parser too
// (it takes `pdfjsWorker` as the parser to run in the same thread), so it needs
// no worker of its own.

import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { extractText, type PdfMessage, type PdfRequest } from "./pdf-text.ts";

/** The parts of a worker's global scope used here (the DOM types describe a page's). */
interface WorkerScope {
  pdfjsWorker?: unknown;
  readonly postMessage: (message: PdfMessage) => void;
  readonly addEventListener: (type: "message", listener: (event: MessageEvent<PdfRequest>) => void) => void;
}

const scope = globalThis as unknown as WorkerScope;
// Loaded while requests are already listened for: none is missed. The reader
// sends none before the worker says it is ready, so its time limit is for reading.
const parser = import("../vendor/pdfjs/pdf.worker.min.mjs").then((module) => {
  // eslint-disable-next-line functional/immutable-data -- pdf.js looks for its parser under this global
  scope.pdfjsWorker = module;
  scope.postMessage({ ready: true });
});

scope.addEventListener("message", ({ data: { id, data, maxLength } }) => {
  parser
    .then(() => extractText(pdfjs, data, maxLength))
    .then(
      (text) => {
        scope.postMessage({ id, text });
      },
      (error: unknown) => {
        scope.postMessage({ id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
      },
    );
});
