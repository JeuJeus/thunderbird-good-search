// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs the real popup outside Thunderbird for the README screenshot and GIF:
// the messenger API is faked, and searches go through the real core over data.ts.
// With ?gif the box starts empty, and opening a result shows the message
// in place of the popup, as Thunderbird would.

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

const GIF = new URLSearchParams(location.search).has("gif");

/** The message opened, over the whole page: a stand-in for Thunderbird's message pane. */
const showOpened = (id: number): void => {
  const message = MESSAGES.find(({ record }) => record.id === id);
  if (!message) return;
  const { subject, author, recipients, date } = message.record;
  const line = (className: string, text: string): HTMLDivElement => {
    const div = document.createElement("div");
    div.className = className;
    div.textContent = text;
    return div;
  };
  const view = document.createElement("article");
  view.id = "opened";
  view.append(
    line("subject", subject),
    line("meta", `From ${author}`),
    line("meta", `To ${recipients}`),
    line("meta", new Date(date).toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" })),
    line("text", message.text),
  );
  const style = document.createElement("style");
  style.textContent = `
    #opened { position: fixed; inset: 0; padding: 20px 24px; background: var(--bg); color: var(--fg); }
    #opened .subject { font-size: 1.25em; font-weight: 600; margin-bottom: 8px; }
    #opened .meta { color: var(--muted); line-height: 1.5; }
    #opened .text { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line); line-height: 1.5; }`;
  document.head.append(style);
  document.body.append(view);
};

const sendMessage = (message: { readonly type: string; readonly id?: number }): Promise<unknown> => {
  if (GIF && message.type === "open" && message.id !== undefined) showOpened(message.id);
  return Promise.resolve({});
};

// Only what the popup calls: the rest of the API is not there.
globalThis.messenger = {
  runtime: { connect: () => port, sendMessage, openOptionsPage: () => Promise.resolve() },
  storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() }, onChanged: noEvent },
  accounts: { list: () => Promise.resolve(ACCOUNTS), onCreated: noEvent, onUpdated: noEvent, onDeleted: noEvent },
  messages: { tags: { list: () => Promise.resolve(TAGS), onCreated: noEvent, onUpdated: noEvent, onDeleted: noEvent } },
} as unknown as Messenger;

localStorage.setItem("good-search:last-query", GIF ? "" : QUERY);
localStorage.removeItem(SORT_KEY);
await import("../../src/popup/popup.ts");
const input = document.getElementById("query");
if (input instanceof HTMLInputElement && !GIF) {
  input.setSelectionRange(QUERY.length, QUERY.length);
  // Suggest for the word at the cursor, now at the end of the query.
  input.dispatchEvent(new Event("click"));
}
