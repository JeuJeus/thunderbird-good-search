// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs the real popup outside Thunderbird for the README screenshot: the
// messenger API is faked, and searches go through the real core over data.ts.

import { createBodyIndex, tokenize } from "../../src/core/body-index.ts";
import { prepare } from "../../src/core/search.ts";
import { createSearchSession } from "../../src/core/session.ts";
import { highlightAll, snippet } from "../../src/core/snippet.ts";
import { parseQuery, searchesText } from "../../src/core/query.ts";
import { SORT_KEY } from "../../src/core/sort.ts";
import { buildVocabulary, suggest } from "../../src/core/suggest.ts";
import type { BackgroundMessage, PopupMessage } from "../../src/protocol.ts";
import type { Messenger, Port } from "../../src/thunderbird.ts";
import { ACCOUNTS, TAGS, MESSAGES, NOW, QUERY, STATUS } from "./data.ts";

Date.now = () => NOW;

const entries = MESSAGES.map(({ record }) => prepare(record));
const index = { version: 1, entries };
const body = createBodyIndex();
body.addAll(MESSAGES.map(({ record, text }) => [record.headerMessageId, tokenize(text), []] as const));
const texts = new Map(MESSAGES.map(({ record, text }) => [record.id, text]));
const vocabulary = buildVocabulary(entries, NOW);
const session = createSearchSession();

const listeners = new Set<(message: unknown) => void | Promise<void>>();
const reply = (message: BackgroundMessage): void => {
  setTimeout(() => {
    listeners.forEach((listener) => {
      void listener(message);
    });
  });
};

/** What the background script would answer, from the dummy mail. */
const answer = (message: PopupMessage): BackgroundMessage => {
  if (message.type === "suggest") {
    return {
      type: "suggestions",
      seq: message.seq,
      ...suggest({ input: message.query, cursor: message.cursor, vocabulary, now: NOW }),
    };
  }
  if (message.type === "preview") {
    const text = texts.get(message.id) ?? null;
    const values = parseQuery(message.query, NOW)
      .terms.filter((term) => !term.negate && searchesText(term))
      .map(({ value }) => value);
    return {
      type: "preview",
      seq: message.seq,
      id: message.id,
      text,
      positions: text ? highlightAll(text, values) : [],
      truncated: false,
    };
  }
  const { total, results } = session.search(index, message.query, {
    now: NOW,
    body,
    ...(message.sort ? { sort: message.sort } : {}),
  });
  return {
    type: "results",
    seq: message.seq,
    query: message.query,
    total,
    status: STATUS,
    results: results.map(({ record, highlights, bodyTerms }) => {
      const found = bodyTerms.length ? snippet(texts.get(record.id) ?? "", bodyTerms) : null;
      return { record, highlights, ...(found ? { snippet: found } : {}) };
    }),
  };
};

const port: Port = {
  name: "search",
  onMessage: { addListener: (listener) => listeners.add(listener) },
  onDisconnect: { addListener: () => undefined },
  postMessage: (message) => {
    reply(answer(message as PopupMessage));
  },
};

const noEvent = { addListener: () => undefined };

// Only what the popup calls: the rest of the API is not there.
globalThis.messenger = {
  runtime: { connect: () => port, sendMessage: () => Promise.resolve({}), openOptionsPage: () => Promise.resolve() },
  storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() }, onChanged: noEvent },
  accounts: { list: () => Promise.resolve(ACCOUNTS), onCreated: noEvent, onUpdated: noEvent, onDeleted: noEvent },
  messages: { tags: { list: () => Promise.resolve(TAGS), onCreated: noEvent, onUpdated: noEvent, onDeleted: noEvent } },
} as unknown as Messenger;

localStorage.setItem("good-search:last-query", QUERY);
localStorage.removeItem(SORT_KEY);
await import("../../src/popup/popup.ts");
const input = document.getElementById("query");
if (input instanceof HTMLInputElement) {
  input.setSelectionRange(QUERY.length, QUERY.length);
  // Suggest for the word at the cursor, now at the end of the query.
  input.dispatchEvent(new Event("click"));
}
