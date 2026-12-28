import { test } from "node:test";
import assert from "node:assert/strict";
import { extractText } from "../../src/background/body-text.js";
import { fakeApi, folder, header } from "../fakes/thunderbird.js";

const inbox = folder("INBOX");
const textOf = (parts) =>
  extractText(fakeApi({ folders: [inbox], messages: { INBOX: [header(1, inbox, { parts })] } }), 1);

test("prefers the plain-text parts, whitespace collapsed", async () => {
  const text = await textOf([
    { contentType: "text/plain", content: "Your Radon\n\n  Regard" },
    { contentType: "text/html", content: "<p>ignored</p>" },
    { contentType: "text/plain; charset=utf-8", content: "is shipped" },
  ]);
  assert.equal(text, "Your Radon Regard is shipped");
});

test("converts HTML-only messages to plain text", async () => {
  assert.equal(await textOf([{ contentType: "TEXT/HTML", content: "<p>Radon <b>Regard</b></p>" }]), "Radon Regard");
});

test("messages without text parts have no text; calendars are skipped", async () => {
  assert.equal(await textOf([]), "");
  assert.equal(await textOf([{ contentType: "text/calendar", content: "BEGIN:VCALENDAR" }]), "");
});
