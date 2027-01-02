// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The worker that reads PDFs for pdf-text.ts: it gets a file's bytes and
// answers with its text. pdf.js runs all of itself in here, its parser too
// (it takes `pdfjsWorker` as the parser to run in the same thread), so it needs
// no worker of its own.

import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { extractText, type PdfReply, type PdfRequest } from "./pdf-text.ts";

/** The parts of a worker's global scope used here (the DOM types describe a page's). */
interface WorkerScope {
  pdfjsWorker?: unknown;
  readonly postMessage: (reply: PdfReply) => void;
  readonly addEventListener: (type: "message", listener: (event: MessageEvent<PdfRequest>) => void) => void;
}

const scope = globalThis as unknown as WorkerScope;
// Loaded while the first request is already being listened for: none is missed.
const parser = import("../vendor/pdfjs/pdf.worker.min.mjs").then((module) => {
  // eslint-disable-next-line functional/immutable-data -- pdf.js looks for its parser under this global
  scope.pdfjsWorker = module;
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
