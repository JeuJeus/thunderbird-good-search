// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A minimal PDF with one line of text per page, in Helvetica, for tests of
// reading PDF attachments; and a stand-in PDF reader that takes a file's bytes
// as its text.

import type { PdfReader } from "../../src/background/pdf-text.ts";

/** A PDF whose pages show `pages`, one line each (ASCII, no parentheses or backslashes). */
export const makePdf = (pages: readonly string[]): Uint8Array => {
  const objects: string[] = [];
  const add = (object: string): number => objects.push(object);
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesId = objects.length + 1 + pages.length * 2;
  const kids = pages.map((text) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const contents = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R ` +
        `/Resources << /Font << /F1 ${font} 0 R >> >> >>`,
    );
  });
  add(`<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] /Count ${kids.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
};

/** A PDF reader that reads a file's bytes as its text, and records what it was given. */
export const fakePdfReader = (): PdfReader & { readonly read: readonly string[] } => {
  const read: string[] = [];
  return {
    read,
    text: (data, maxLength) => {
      const text = new TextDecoder().decode(data);
      read.push(text);
      return Promise.resolve(text.slice(0, maxLength));
    },
  };
};
