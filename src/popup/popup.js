// SPDX-License-Identifier: AGPL-3.0-or-later

import { actionForKey, moveSelection } from "./keys.js";
import { segments, displayAuthor, formatDate } from "../core/display.js";

const api = globalThis.messenger ?? globalThis.browser;
const LAST_QUERY = "good-search:last-query";
const RESEARCH_WHILE_INDEXING_MS = 1000;

const input = document.getElementById("query");
const list = document.getElementById("results");
const statusLine = document.getElementById("status");

const state = { seq: 0, results: [], selected: -1, status: null, total: 0 };
const port = api.runtime.connect({ name: "search" });

// --- rendering -------------------------------------------------------------

const el = (tag, className, children = []) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const highlighted = (text, positions) =>
  segments(text, positions).map(({ text: part, match }) => (match ? el("mark", "", [part]) : part));

const resultRow = ({ record, highlights }, index) => {
  const author = displayAuthor(record.author, highlights.author);
  const meta = [...highlighted(author.text, author.positions), el("span", "sep", [" · "]), ...highlighted(record.folder, highlights.folder)];
  if (highlights.recipients) meta.push(el("span", "sep", [" → "]), ...highlighted(record.recipients, highlights.recipients));

  const row = el("li", `result${record.read ? "" : " unread"}`, [
    el("div", "line", [
      el("span", "subject", highlighted(record.subject || "(no subject)", highlights.subject)),
      ...(record.flagged ? [el("span", "flag", ["★"])] : []),
      el("span", "date", [formatDate(record.date, Date.now())]),
    ]),
    el("div", "line", [el("span", "meta", meta)]),
  ]);
  row.id = `result-${index}`;
  row.setAttribute("role", "option");
  row.addEventListener("mousemove", () => select(index));
  row.addEventListener("click", () => open(index, "folder"));
  row.addEventListener("auxclick", (event) => event.button === 1 && open(index, "tab"));
  return row;
};

const statusText = ({ status, total, results }) => {
  if (!status) return "";
  const count = `${status.messages.toLocaleString()} messages`;
  const found = input.value.trim() ? `${total.toLocaleString()} found · ` : "";
  if (status.state === "loading") return "Loading index…";
  if (status.state === "indexing") return `${found}Indexing… ${count} (${status.foldersDone}/${status.foldersTotal} folders)`;
  return results.length || input.value.trim() ? `${found}${count}` : count;
};

const render = () => {
  list.replaceChildren(
    ...(state.results.length
      ? state.results.map(resultRow)
      : [el("li", "empty", [state.status?.state === "ready" ? "No messages found." : "Indexing your mail…"])]),
  );
  renderSelection();
  statusLine.textContent = statusText(state);
};

const renderSelection = () => {
  list.querySelectorAll('[aria-selected="true"]').forEach((row) => row.removeAttribute("aria-selected"));
  const row = document.getElementById(`result-${state.selected}`);
  row?.setAttribute("aria-selected", "true");
  row?.scrollIntoView({ block: "nearest" });
  input.setAttribute("aria-activedescendant", row?.id ?? "");
};

// --- actions ---------------------------------------------------------------

const select = (index) => {
  if (index === state.selected) return;
  state.selected = index;
  renderSelection();
};

const open = async (index, mode) => {
  const hit = state.results[index];
  if (!hit) return;
  // The background closes this window, then opens the message in the window below.
  await api.runtime.sendMessage({ type: "open", id: hit.record.id, mode });
};

const close = () => api.runtime.sendMessage({ type: "close" }).catch(() => window.close());

const runSearch = () => {
  localStorage.setItem(LAST_QUERY, input.value);
  port.postMessage({ type: "search", query: input.value, seq: ++state.seq });
};

port.onMessage.addListener((message) => {
  if (message.type === "results" && message.seq === state.seq) {
    Object.assign(state, { results: message.results, total: message.total, status: message.status, selected: message.results.length ? 0 : -1 });
    render();
  } else if (message.type === "status") {
    state.status = message.status;
    statusLine.textContent = statusText(state);
  }
});

// While indexing, re-run the search now and then so new matches show up.
setInterval(() => {
  if (state.status?.state === "indexing") runSearch();
}, RESEARCH_WHILE_INDEXING_MS);

input.addEventListener("input", runSearch);
input.addEventListener("keydown", (event) => {
  const action = actionForKey(event);
  if (!action) return;
  event.preventDefault();
  if (action.type === "move") select(moveSelection(state.selected, action.delta, state.results.length));
  else if (action.type === "open") open(state.selected, action.mode);
  else if (action.type === "close") close();
});

// Start where the user left off, with the old query selected so typing replaces it.
input.value = localStorage.getItem(LAST_QUERY) ?? "";
input.select();
input.focus();
runSearch();
