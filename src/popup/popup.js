// SPDX-License-Identifier: AGPL-3.0-or-later

import { actionForKey, moveSelection } from "./keys.js";
import { segments, displayAuthor, displayPlace, displayTags, accountColors, formatDate } from "../core/display.js";
import { TAG_SEPARATOR } from "../core/record.js";
import { SETTINGS_KEY, normalizeSettings, resolveOpenMode } from "../core/settings.js";

const api = globalThis.messenger ?? globalThis.browser;
const LAST_QUERY = "good-search:last-query";
const RESEARCH_WHILE_INDEXING_MS = 1000;

const input = document.getElementById("query");
const list = document.getElementById("results");
const statusLine = document.getElementById("status");
const suggestionList = document.getElementById("suggestions");

// Where Enter and a click open a result (settings); the footer says what each key does.
let openMode = "folder";
const HINTS = { folder: "show", tab: "tab", window: "window" };
const showOpenHints = () => {
  document.getElementById("hint-enter").textContent = HINTS[resolveOpenMode(null, openMode)];
  document.getElementById("hint-shift").textContent = HINTS[resolveOpenMode("tab", openMode)];
  document.getElementById("hint-ctrl").textContent = HINTS[resolveOpenMode("window", openMode)];
};
api.storage.local
  .get(SETTINGS_KEY)
  .then((stored) => {
    openMode = normalizeSettings(stored[SETTINGS_KEY]).openMode;
    showOpenHints();
  })
  .catch(() => {});

/** How far indexing has got, to tell whether a search may find more now. */
const progressOf = (status) => `${status?.messages}:${status?.text?.done}`;

const suggestions = { seq: 0, start: 0, end: 0, items: [], selected: 0 };
const state = {
  seq: 0,
  query: null,
  results: [],
  selected: -1,
  status: null,
  /** progressOf(status) when the shown results were searched. */
  searchedAt: null,
  /** The shown results, serialized, to skip redrawing identical ones. */
  shown: null,
  notice: null,
  total: 0,
  colors: new Map(),
  tagColors: new Map(),
};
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

/** "● Account / Folder", the dot in the account's color. */
const placeParts = (record, positions) => {
  const { account, folder } = displayPlace(record, positions);
  if (!account.text) return highlighted(folder.text, folder.positions);
  return [
    dotted("dot", state.colors.get(record.accountId)),
    el("span", "account", highlighted(account.text, account.positions)),
    el("span", "sep", [" / "]),
    ...highlighted(folder.text, folder.positions),
  ];
};

const dotted = (className, color) => {
  const dot = el("span", className);
  dot.style.setProperty("--dot-color", color ?? "var(--muted)");
  return dot;
};

/** A chip per tag: a dot in the tag's Thunderbird color, then its name. */
const tagChips = (record, positions) =>
  displayTags(record.tagNames, positions, TAG_SEPARATOR).map(({ text, positions: at }, i) =>
    el("span", "tag", [dotted("dot", state.tagColors.get(record.tags[i])), ...highlighted(text, at)]),
  );

const resultRow = ({ record, highlights, snippet }, index, now) => {
  const author = displayAuthor(record.author, highlights.author);
  const meta = [
    ...highlighted(author.text, author.positions),
    el("span", "sep", [" · "]),
    ...placeParts(record, highlights.folder),
  ];
  if (highlights.recipients)
    meta.push(el("span", "sep", [" → "]), ...highlighted(record.recipients, highlights.recipients));

  const row = el("li", `result${record.read ? "" : " unread"}`, [
    el("div", "line", [
      el("span", "subject", highlighted(record.subject || "(no subject)", highlights.subject)),
      ...tagChips(record, highlights.tags),
      ...(record.flagged ? [el("span", "flag", ["★"])] : []),
      el("span", "date", [formatDate(record.date, now)]),
    ]),
    el("div", "line", [el("span", "meta", meta)]),
    ...(snippet ? [el("div", "line", [el("span", "snippet", highlighted(snippet.text, snippet.positions))])] : []),
  ]);
  row.id = `result-${index}`;
  row.setAttribute("role", "option");
  row.addEventListener("mousemove", () => select(index, { scroll: false }));
  row.addEventListener("click", () => open(index, resolveOpenMode(null, openMode)));
  row.addEventListener("auxclick", (event) => event.button === 1 && open(index, resolveOpenMode("tab", openMode)));
  return row;
};

/** Progress of the text index while it reads messages, e.g. " · text 41,200/100,000". */
const textProgress = (text) => {
  if (text?.state === "loading") return ` · loading text index (${text.done.toLocaleString()})`;
  if (text?.state === "indexing") return ` · text ${text.done.toLocaleString()}/${text.total.toLocaleString()}`;
  return "";
};

const statusText = ({ status, total, results, notice }) => {
  if (notice) return notice;
  if (!status) return "";
  const count = `${status.messages.toLocaleString()} messages${textProgress(status.text)}`;
  const found = input.value.trim() ? `${total.toLocaleString()} found · ` : "";
  if (status.state === "loading") return "Loading index…";
  if (status.state === "indexing")
    return `${found}Indexing… ${count} (${status.foldersDone}/${status.foldersTotal} folders)`;
  return results.length || input.value.trim() ? `${found}${count}` : count;
};

/** Rebuild the result list; `scroll` brings the selected row into view (not on a mere refresh). */
const render = ({ scroll = true } = {}) => {
  const now = Date.now();
  list.replaceChildren(
    ...(state.results.length
      ? state.results.map((hit, i) => resultRow(hit, i, now))
      : [el("li", "empty", [state.status?.state === "ready" ? "No messages found." : "Indexing your mail…"])]),
  );
  renderSelection({ scroll });
  statusLine.textContent = statusText(state);
};

const renderSelection = ({ scroll = true } = {}) => {
  list.querySelectorAll('[aria-selected="true"]').forEach((row) => row.removeAttribute("aria-selected"));
  const row = document.getElementById(`result-${state.selected}`);
  row?.setAttribute("aria-selected", "true");
  if (scroll) row?.scrollIntoView({ block: "nearest" });
  input.setAttribute("aria-activedescendant", row?.id ?? "");
};

// --- suggestions -----------------------------------------------------------

const renderSuggestions = () => {
  suggestionList.hidden = suggestions.items.length === 0;
  suggestionList.replaceChildren(
    ...suggestions.items.map((item, i) => {
      const chip = el("li", `suggestion ${item.kind}`, [
        el("span", "label", [item.label]),
        ...(item.detail ? [el("span", "detail", [item.detail])] : []),
      ]);
      chip.id = `suggestion-${i}`;
      chip.setAttribute("role", "option");
      if (i === suggestions.selected) chip.setAttribute("aria-selected", "true");
      // mousedown, not click: keep the focus (and the cursor) in the input.
      chip.addEventListener("mousedown", (event) => {
        event.preventDefault();
        complete(i);
      });
      return chip;
    }),
  );
  suggestionList.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

const requestSuggestions = () =>
  port.postMessage({ type: "suggest", query: input.value, cursor: input.selectionStart, seq: ++suggestions.seq });

const moveSuggestion = (delta) => {
  const count = suggestions.items.length;
  if (count === 0) return;
  suggestions.selected = (suggestions.selected + delta + count) % count;
  renderSuggestions();
};

/** Put suggestion `index` in place of the word it completes, then search and suggest again. */
const complete = (index) => {
  const item = suggestions.items[index];
  if (!item) return;
  const before = input.value.slice(0, suggestions.start);
  let after = input.value.slice(suggestions.end);
  if (item.insert.endsWith(" ")) after = after.replace(/^\s+/, "");
  input.value = before + item.insert + after;
  const cursor = before.length + item.insert.length;
  input.setSelectionRange(cursor, cursor);
  searchTyped();
  requestSuggestions();
};

// --- actions ---------------------------------------------------------------

const select = (index, { scroll = true } = {}) => {
  if (index === state.selected) return;
  state.selected = index;
  renderSelection({ scroll });
};

const NOTICE_MS = 5000;
let noticeTimer = null;

/** Show `text` in the status line for a while, in place of the status. */
const notify = (text) => {
  state.notice = text;
  statusLine.textContent = statusText(state);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    state.notice = null;
    statusLine.textContent = statusText(state);
  }, NOTICE_MS);
};

const open = async (index, mode) => {
  const hit = state.results[index];
  if (!hit) return;
  // The background closes this window, then opens the message in the window below,
  // unless the message is gone: then it drops it from the index and this window stays.
  const reply = await api.runtime.sendMessage({ type: "open", id: hit.record.id, mode });
  if (reply?.gone) {
    notify("That message no longer exists in Thunderbird; it was removed from the index.");
    runSearch();
  }
};

const close = () => api.runtime.sendMessage({ type: "close" }).catch(() => window.close());

const runSearch = () => port.postMessage({ type: "search", query: input.value, seq: ++state.seq });

/** Search for what the user typed, and remember it for the next time the popup opens. */
const searchTyped = () => {
  localStorage.setItem(LAST_QUERY, input.value);
  runSearch();
};

port.onMessage.addListener((message) => {
  if (message.type === "results" && message.seq === state.seq) {
    // The same query again (re-run while indexing) keeps the selected message
    // selected and the list where the user scrolled it; unchanged results are not redrawn.
    const refresh = message.query === state.query;
    const shown = JSON.stringify(message.results);
    const kept = refresh ? state.results[state.selected]?.record.id : undefined;
    const at = message.results.findIndex((hit) => hit.record.id === kept);
    Object.assign(state, {
      query: message.query,
      results: message.results,
      total: message.total,
      status: message.status,
      searchedAt: progressOf(message.status),
      selected: at >= 0 ? at : message.results.length ? 0 : -1,
    });
    if (refresh && shown === state.shown) statusLine.textContent = statusText(state);
    else render({ scroll: !refresh });
    state.shown = shown;
  } else if (message.type === "suggestions" && message.seq === suggestions.seq) {
    Object.assign(suggestions, { start: message.start, end: message.end, items: message.items, selected: 0 });
    renderSuggestions();
  } else if (message.type === "status") {
    state.status = message.status;
    statusLine.textContent = statusText(state);
  }
});

// While indexing (headers or text), re-run the search now and then so new matches show
// up, but only once the index has grown since the last search.
setInterval(() => {
  const { status } = state;
  const indexing = status?.state === "indexing" || ["loading", "indexing"].includes(status?.text?.state);
  if (indexing && progressOf(status) !== state.searchedAt) runSearch();
}, RESEARCH_WHILE_INDEXING_MS);

document.getElementById("settings").addEventListener("click", async (event) => {
  event.preventDefault();
  await api.runtime.openOptionsPage();
  close();
});

input.addEventListener("input", () => {
  searchTyped();
  requestSuggestions();
});
// Moving the cursor to another word suggests for that word.
input.addEventListener("keyup", (event) => {
  if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) requestSuggestions();
});
input.addEventListener("click", requestSuggestions);
input.addEventListener("keydown", (event) => {
  const action = actionForKey(event, openMode);
  if (!action) return;
  event.preventDefault();
  if (action.type === "move") select(moveSelection(state.selected, action.delta, state.results.length));
  else if (action.type === "open") open(state.selected, action.mode);
  else if (action.type === "close") close();
  else if (action.type === "complete") complete(suggestions.selected);
  else if (action.type === "suggestion") moveSuggestion(action.delta);
});

// Account colors follow the accounts' order in the folder pane; tags have their own.
Promise.all(
  [
    api.accounts.list(false).then((accounts) => (state.colors = accountColors(accounts))),
    api.messages.tags.list().then((tags) => (state.tagColors = new Map(tags.map((tag) => [tag.key, tag.color])))),
  ].map((loading) => loading.catch(() => {})),
).then(() => state.query !== null && render());

// Start where the user left off, with the old query selected so typing replaces it.
input.value = localStorage.getItem(LAST_QUERY) ?? "";
input.select();
input.focus();
runSearch();
requestSuggestions();
