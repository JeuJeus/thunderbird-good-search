// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs the real popup outside Thunderbird for the README screenshot: the
// messenger API is faked, and searches go through the real core over data.js.

import { createSearchSession } from "../../src/core/session.js";
import { prepare } from "../../src/core/search.js";
import { createBodyIndex, tokenize } from "../../src/core/body-index.js";
import { snippet } from "../../src/core/snippet.js";
import { buildVocabulary, suggest } from "../../src/core/suggest.js";
import { ACCOUNTS, TAGS, MESSAGES, NOW, QUERY, STATUS } from "./data.js";

Date.now = () => NOW;

const entries = MESSAGES.map(({ record }) => prepare(record));
const index = { version: 1, entries };
const body = createBodyIndex();
body.addAll(MESSAGES.map(({ record, text }) => [record.headerMessageId, tokenize(text), []]));
const texts = new Map(MESSAGES.map(({ record, text }) => [record.id, text]));
const vocabulary = buildVocabulary(entries, NOW);
const session = createSearchSession();

const listeners = [];
const reply = (message) => setTimeout(() => listeners.forEach((listener) => listener(message)));
const port = {
  onMessage: { addListener: (listener) => listeners.push(listener) },
  postMessage(message) {
    if (message.type === "suggest") {
      reply({
        type: "suggestions",
        seq: message.seq,
        ...suggest({ input: message.query, cursor: message.cursor, vocabulary, now: NOW }),
      });
      return;
    }
    const { total, results } = session.search(index, message.query, { now: NOW, body });
    reply({
      type: "results",
      seq: message.seq,
      query: message.query,
      total,
      status: STATUS,
      results: results.map(({ record, highlights, bodyTerms }) => {
        const found = bodyTerms.length ? snippet(texts.get(record.id), bodyTerms) : null;
        return { record, highlights, ...(found ? { snippet: found } : {}) };
      }),
    });
  },
};

globalThis.messenger = {
  runtime: { connect: () => port, sendMessage: async () => ({}), openOptionsPage: async () => {} },
  storage: { local: { get: async () => ({}) } },
  accounts: { list: async () => ACCOUNTS },
  messages: { tags: { list: async () => TAGS } },
};

localStorage.setItem("good-search:last-query", QUERY);
await import("../../src/popup/popup.js");
const input = document.getElementById("query");
input.setSelectionRange(QUERY.length, QUERY.length);
// Suggest for the word at the cursor, now at the end of the query.
input.dispatchEvent(new Event("click"));
