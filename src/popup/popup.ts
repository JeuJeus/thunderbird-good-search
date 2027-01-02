// SPDX-License-Identifier: AGPL-3.0-or-later

import { actionForKey, isPeekKey, moveSelection, type KeyAction } from "./keys.ts";
import { statusText } from "./status.ts";
import { cell } from "../core/cell.ts";
import {
  segments,
  displayAuthor,
  displayPlace,
  displayTags,
  accountColors,
  formatDate,
  formatDateTime,
} from "../core/display.ts";
import { TAG_SEPARATOR, type MessageRecord } from "../core/record.ts";
import type { Snippet } from "../core/snippet.ts";
import {
  SETTINGS_KEY,
  SHOW_SECTION_KEY,
  normalizeSettings,
  resolveOpenMode,
  type OpenMode,
  SECTIONS,
  type Section,
} from "../core/settings.ts";
import { SORT_KEY, isSort, nextSort, normalizeSort, type Sort } from "../core/sort.ts";
import type { Suggestion } from "../core/suggest.ts";
import type { BackgroundMessage, PopupMessage, ResultItem, Status } from "../protocol.ts";
import { messengerApi } from "../thunderbird.ts";
import { byId, el, setHidden, setInputText, setSelected, setText } from "../ui/dom.ts";
import { openFeedbackMail } from "../ui/feedback.ts";

const api = messengerApi();
const LAST_QUERY = "good-search:last-query";
const RESEARCH_WHILE_INDEXING_MS = 1000;
const NOTICE_MS = 5000;
const MIDDLE_BUTTON = 1;
/** Ctrl held this long shows the preview: a Ctrl+key shortcut typed quickly does not flash it. */
const PEEK_DELAY_MS = 250;

const input = byId("query", HTMLInputElement);
const list = byId("results", HTMLUListElement);
const statusLine = byId("status", HTMLElement);
const suggestionList = byId("suggestions", HTMLUListElement);
const preview = byId("preview", HTMLElement);
const previewHead = byId("preview-head", HTMLElement);
const previewText = byId("preview-text", HTMLElement);

interface SuggestionState {
  readonly seq: number;
  readonly start: number;
  readonly end: number;
  readonly items: readonly Suggestion[];
  readonly selected: number;
  /** The input the last request was for, and the input `items` were made for. */
  readonly asked: string;
  readonly shownFor: string;
}

interface PopupState {
  readonly seq: number;
  readonly query: string | null;
  readonly results: readonly ResultItem[];
  readonly selected: number;
  readonly status: Status | null;
  /** progressOf(status) when the shown results were searched. */
  readonly searchedAt: string | null;
  /** The shown results, serialized, to skip redrawing identical ones. */
  readonly shown: string | null;
  readonly notice: string | null;
  readonly total: number;
  /** Whether `total` is only an upper bound (see protocol.ts). */
  readonly approximate: boolean;
  readonly colors: ReadonlyMap<string, string>;
  readonly tagColors: ReadonlyMap<string, string>;
  /** Where Enter and a click open a result (settings). */
  readonly openMode: OpenMode;
  /** The order of the results: the one chosen last time, from localStorage (read synchronously, for the first search). */
  readonly sort: Sort;
}

const suggestions = cell<SuggestionState>({
  seq: 0,
  start: 0,
  end: 0,
  items: [],
  selected: 0,
  asked: "",
  shownFor: "",
});
const state = cell<PopupState>({
  seq: 0,
  query: null,
  results: [],
  selected: -1,
  status: null,
  searchedAt: null,
  shown: null,
  notice: null,
  total: 0,
  approximate: false,
  colors: new Map(),
  tagColors: new Map(),
  openMode: "folder",
  sort: normalizeSort(localStorage.getItem(SORT_KEY)),
});
const change = (changes: Partial<PopupState>): void => {
  state.update((current) => ({ ...current, ...changes }));
};
const port = api.runtime.connect({ name: "search" });
const send = (message: PopupMessage): void => {
  port.postMessage(message);
};

// The footer says what each key does, for the open mode in the settings.
const HINTS: Readonly<Record<OpenMode, string>> = { folder: "show", tab: "tab", window: "window" };
const showOpenHints = (): void => {
  const { openMode } = state.get();
  setText(byId("hint-enter", HTMLElement), HINTS[resolveOpenMode(null, openMode)]);
  setText(byId("hint-shift", HTMLElement), HINTS[resolveOpenMode("tab", openMode)]);
  setText(byId("hint-ctrl", HTMLElement), HINTS[resolveOpenMode("window", openMode)]);
};
api.storage.local
  .get(SETTINGS_KEY)
  .then((stored) => {
    change({ openMode: normalizeSettings(stored[SETTINGS_KEY]).openMode });
    showOpenHints();
  })
  .catch(() => undefined);

/** How far indexing has got, to tell whether a search may find more now. */
const progressOf = (status: Status | null): string => `${status?.messages ?? ""}:${status?.text?.done ?? ""}`;

// --- rendering -------------------------------------------------------------

const highlighted = (text: string, positions: readonly number[] = []): readonly (Node | string)[] =>
  segments(text, positions).map(({ text: part, match }) => (match ? el("mark", "", [part]) : part));

const dotted = (className: string, color: string | undefined): HTMLSpanElement => {
  const dot = el("span", className);
  dot.style.setProperty("--dot-color", color ?? "var(--muted)");
  return dot;
};

/** "● Account / Folder", the dot in the account's color. */
const placeParts = (record: MessageRecord, positions: readonly number[] | undefined): readonly (Node | string)[] => {
  const { account, folder } = displayPlace(record, positions);
  if (!account.text) return highlighted(folder.text, folder.positions);
  return [
    dotted("dot", state.get().colors.get(record.accountId ?? "")),
    el("span", "account", highlighted(account.text, account.positions)),
    el("span", "sep", [" / "]),
    ...highlighted(folder.text, folder.positions),
  ];
};

/** A chip per tag: a dot in the tag's Thunderbird color, then its name. */
const tagChips = (record: MessageRecord, positions: readonly number[] | undefined): readonly HTMLSpanElement[] =>
  displayTags(record.tagNames, positions, TAG_SEPARATOR).map(({ text, positions: at }, i) =>
    el("span", "tag", [dotted("dot", state.get().tagColors.get(record.tags[i] ?? "")), ...highlighted(text, at)]),
  );

/** The second line of a row: sender, place, and the recipients if they matched. */
const metaParts = ({ record, highlights }: ResultItem): readonly (Node | string)[] => {
  const author = displayAuthor(record.author, highlights.author);
  const recipients = highlights.recipients
    ? [el("span", "sep", [" → "]), ...highlighted(record.recipients, highlights.recipients)]
    : [];
  return [
    ...highlighted(author.text, author.positions),
    el("span", "sep", [" · "]),
    ...placeParts(record, highlights.folder),
    ...recipients,
  ];
};

/** The snippet of a result, after the name of the attachment it is from, if it is from one. */
const snippetLine = (snippet: Snippet | undefined): readonly HTMLDivElement[] =>
  snippet
    ? [
        el("div", "line", [
          ...(snippet.file === undefined ? [] : [el("span", "snippet-file", [`📎 ${snippet.file || "attachment"}`])]),
          el("span", "snippet", highlighted(snippet.text, snippet.positions)),
        ]),
      ]
    : [];

const resultRow = (hit: ResultItem, index: number, now: number): HTMLLIElement => {
  const { record, highlights, snippet } = hit;
  const row = el("li", `result${record.read ? "" : " unread"}`, [
    el("div", "line", [
      el("span", "subject", highlighted(record.subject || "(no subject)", highlights.subject)),
      ...tagChips(record, highlights.tags),
      ...(record.flagged ? [el("span", "flag", ["★"])] : []),
      el("span", "date", [formatDate(record.date, now)]),
    ]),
    el("div", "line", [el("span", "meta", metaParts(hit))]),
    ...snippetLine(snippet),
  ]);
  row.setAttribute("id", `result-${index}`);
  row.setAttribute("role", "option");
  row.addEventListener("mousemove", () => {
    select(index, { scroll: false });
  });
  row.addEventListener("click", () => {
    tryOpen(index, resolveOpenMode(null, state.get().openMode));
  });
  row.addEventListener("auxclick", (event) => {
    if (event.button === MIDDLE_BUTTON) tryOpen(index, resolveOpenMode("tab", state.get().openMode));
  });
  return row;
};

const statusLineText = (): string => statusText({ ...state.get(), hasQuery: input.value.trim() !== "" });
const showStatusLine = (): void => {
  setText(statusLine, statusLineText());
};

const renderSelection = ({ scroll = true }: { readonly scroll?: boolean } = {}): void => {
  list.querySelectorAll('[aria-selected="true"]').forEach((row) => {
    row.removeAttribute("aria-selected");
  });
  const row = document.getElementById(`result-${state.get().selected}`);
  row?.setAttribute("aria-selected", "true");
  if (scroll) row?.scrollIntoView({ block: "nearest" });
  input.setAttribute("aria-activedescendant", row?.id ?? "");
  requestPreview();
};

// --- preview ---------------------------------------------------------------

interface PeekState {
  /** The timer that shows the preview once Ctrl has been held long enough. */
  readonly timer: ReturnType<typeof setTimeout> | undefined;
  readonly shown: boolean;
  /** The message shown, and the number of the last request (older replies are dropped). */
  readonly id: number | null;
  readonly seq: number;
}

const peek = cell<PeekState>({ timer: undefined, shown: false, id: null, seq: 0 });

const note = (text: string): HTMLSpanElement => el("span", "note", [text]);

/** The head of the preview: subject, sender, recipients, date and place. */
const previewHeadOf = ({ record }: ResultItem): readonly HTMLElement[] => [
  el("div", "line", [el("span", "subject", [record.subject || "(no subject)"])]),
  el("div", "line", [el("span", "meta", [record.author])]),
  ...(record.recipients ? [el("div", "line", [el("span", "meta", ["To ", record.recipients])])] : []),
  el("div", "line", [
    el("span", "meta", placeParts(record, undefined)),
    el("span", "date", [formatDateTime(record.date)]),
  ]),
];

/** Ask for the text of the selected message, if the preview is shown and shows another. */
const requestPreview = (): void => {
  const { shown, id } = peek.get();
  if (!shown) return;
  const { results, selected } = state.get();
  const hit = results[selected];
  if (!hit) {
    peek.update((current) => ({ ...current, id: null }));
    previewHead.replaceChildren();
    previewText.replaceChildren(note("No message selected."));
    return;
  }
  if (hit.record.id === id) return;
  const seq = peek.get().seq + 1;
  peek.update((current) => ({ ...current, id: hit.record.id, seq }));
  previewHead.replaceChildren(...previewHeadOf(hit));
  previewText.replaceChildren(note("…"));
  send({ type: "preview", id: hit.record.id, query: input.value, seq });
};

const showPreviewText = (message: Extract<BackgroundMessage, { readonly type: "preview" }>): void => {
  if (message.seq !== peek.get().seq) return;
  if (message.text === null) {
    previewText.replaceChildren(
      note("No text stored for this message: Text is off for its folder, or it has not been read yet."),
    );
    return;
  }
  previewText.replaceChildren(
    ...highlighted(message.text, message.positions),
    ...(message.truncated ? ["\n\n", note("Only the start of the text is stored.")] : []),
  );
  const first = previewText.querySelector("mark");
  if (first) first.scrollIntoView({ block: "center" });
  else previewText.scrollTo({ top: 0 });
};

const startPeek = (): void => {
  const { timer, shown } = peek.get();
  if (timer !== undefined || shown) return;
  peek.update((current) => ({
    ...current,
    timer: setTimeout(() => {
      peek.update((now) => ({ ...now, timer: undefined, shown: true, id: null }));
      setHidden(preview, false);
      requestPreview();
    }, PEEK_DELAY_MS),
  }));
};

/** Forget a peek that has not shown yet: another key came with Ctrl. */
const cancelPendingPeek = (): void => {
  clearTimeout(peek.get().timer);
  peek.update((current) => ({ ...current, timer: undefined }));
};

const endPeek = (): void => {
  cancelPendingPeek();
  peek.update((current) => ({ ...current, shown: false, id: null }));
  setHidden(preview, true);
};

/** Rebuild the result list; `scroll` brings the selected row into view (not on a mere refresh). */
const render = ({ scroll = true }: { readonly scroll?: boolean } = {}): void => {
  const { results, status } = state.get();
  const now = Date.now();
  list.replaceChildren(
    ...(results.length
      ? results.map((hit, i) => resultRow(hit, i, now))
      : [el("li", "empty", [status?.state === "ready" ? "No messages found." : "Indexing your mail…"])]),
  );
  renderSelection({ scroll });
  showStatusLine();
};

// --- suggestions -----------------------------------------------------------

const suggestionChip = (item: Suggestion, i: number): HTMLLIElement => {
  const chip = el("li", `suggestion ${item.kind}`, [
    el("span", "label", [item.label]),
    ...(item.detail ? [el("span", "detail", [item.detail])] : []),
  ]);
  chip.setAttribute("id", `suggestion-${i}`);
  chip.setAttribute("role", "option");
  if (i === suggestions.get().selected) chip.setAttribute("aria-selected", "true");
  // mousedown, not click: keep the focus (and the cursor) in the input.
  chip.addEventListener("mousedown", (event) => {
    event.preventDefault();
    complete(i);
  });
  return chip;
};

const renderSuggestions = (): void => {
  const { items } = suggestions.get();
  setHidden(suggestionList, items.length === 0);
  suggestionList.replaceChildren(...items.map(suggestionChip));
  suggestionList.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

const requestSuggestions = (): void => {
  const seq = suggestions.get().seq + 1;
  suggestions.update((current) => ({ ...current, seq, asked: input.value }));
  send({ type: "suggest", query: input.value, cursor: input.selectionStart ?? input.value.length, seq });
};

const moveSuggestion = (delta: number): void => {
  const { items, selected } = suggestions.get();
  if (items.length === 0) return;
  suggestions.update((current) => ({ ...current, selected: (selected + delta + items.length) % items.length }));
  renderSuggestions();
};

/** Put suggestion `index` in place of the word it completes, then search and suggest again. */
const complete = (index: number): void => {
  const { items, start, end, shownFor } = suggestions.get();
  const item = items[index];
  // Typed on since these were suggested: their offsets are for another input.
  if (!item || input.value !== shownFor) return;
  const before = input.value.slice(0, start);
  const rest = input.value.slice(end);
  const after = item.insert.endsWith(" ") ? rest.replace(/^\s+/, "") : rest;
  setInputText(input, before + item.insert + after, before.length + item.insert.length);
  searchTyped();
  requestSuggestions();
};

// --- actions ---------------------------------------------------------------

const select = (index: number, { scroll = true }: { readonly scroll?: boolean } = {}): void => {
  if (index === state.get().selected) return;
  change({ selected: index });
  renderSelection({ scroll });
};

const noticeTimer = cell<ReturnType<typeof setTimeout> | undefined>(undefined);

/** Show `text` in the status line for a while, in place of the status. */
const notify = (text: string): void => {
  change({ notice: text });
  showStatusLine();
  clearTimeout(noticeTimer.get());
  noticeTimer.set(
    setTimeout(() => {
      change({ notice: null });
      showStatusLine();
    }, NOTICE_MS),
  );
};

const runSearch = (): void => {
  const seq = state.get().seq + 1;
  change({ seq });
  send({ type: "search", query: input.value, seq, sort: state.get().sort });
};

// --- sort: a menu next to the search box ------------------------------------

const sortMenu = byId("sort", HTMLSelectElement);

const showSort = (): void => {
  setSelected(sortMenu, state.get().sort);
};

/** Sort the results another way, remember it, and search again. */
const changeSort = (sort: Sort): void => {
  change({ sort });
  showSort();
  localStorage.setItem(SORT_KEY, sort);
  runSearch();
};

sortMenu.addEventListener("change", () => {
  const { value } = sortMenu;
  if (isSort(value)) changeSort(value);
  input.focus();
});

/** Search for what the user typed, and remember it for the next time the popup opens. */
const searchTyped = (): void => {
  localStorage.setItem(LAST_QUERY, input.value);
  runSearch();
};

const isGone = (reply: unknown): boolean =>
  typeof reply === "object" && reply !== null && (reply as { readonly gone?: unknown }).gone === true;

const open = async (index: number, mode: OpenMode): Promise<void> => {
  const hit = state.get().results[index];
  if (!hit) return;
  // The background closes this window, then opens the message in the window below,
  // unless the message is gone: then it drops it from the index and this window stays.
  const reply = await api.runtime.sendMessage({ type: "open", id: hit.record.id, mode });
  if (isGone(reply)) {
    notify("That message no longer exists in Thunderbird; it was removed from the index.");
    runSearch();
  }
};

/** Open a result; a failed request is logged, not left unhandled. */
const tryOpen = (index: number, mode: OpenMode): void => {
  open(index, mode).catch((error: unknown) => {
    console.warn("[good-search] could not open the message:", error);
  });
};

const close = (): void => {
  api.runtime.sendMessage({ type: "close" }).catch(() => {
    window.close();
  });
};

/** The row to select in new results: the message `keptId` if it is still there, else the first. */
const selectionIn = (results: readonly ResultItem[], keptId: number | undefined): number => {
  const at = results.findIndex((hit) => hit.record.id === keptId);
  if (at >= 0) return at;
  return results.length ? 0 : -1;
};

const showResults = (message: Extract<BackgroundMessage, { readonly type: "results" }>): void => {
  const current = state.get();
  if (message.seq !== current.seq) return;
  // The same query again (re-run while indexing) keeps the selected message
  // selected and the list where the user scrolled it; unchanged results are not redrawn.
  const refresh = message.query === current.query;
  const shown = JSON.stringify(message.results);
  const kept = refresh ? current.results[current.selected]?.record.id : undefined;
  change({
    query: message.query,
    results: message.results,
    total: message.total,
    approximate: message.approximate ?? false,
    status: message.status,
    searchedAt: progressOf(message.status),
    selected: selectionIn(message.results, kept),
    shown,
  });
  if (refresh && shown === current.shown) showStatusLine();
  else render({ scroll: !refresh });
};

const showSuggestions = (message: Extract<BackgroundMessage, { readonly type: "suggestions" }>): void => {
  if (message.seq !== suggestions.get().seq) return;
  suggestions.update((current) => ({
    ...current,
    start: message.start,
    end: message.end,
    items: message.items,
    selected: 0,
    shownFor: current.asked,
  }));
  renderSuggestions();
};

// The background's messages, as protocol.ts describes them.
port.onMessage.addListener((raw) => {
  const message = raw as BackgroundMessage;
  if (message.type === "results") showResults(message);
  else if (message.type === "suggestions") showSuggestions(message);
  else if (message.type === "preview") showPreviewText(message);
  else {
    change({ status: message.status });
    showStatusLine();
  }
});

/** Whether the header or text index is still being built. */
const isIndexing = (status: Status | null): boolean =>
  status?.state === "indexing" || status?.text?.state === "loading" || status?.text?.state === "indexing";

// While indexing, re-run the search now and then so new matches show up, but
// only once the index has grown since the last search.
setInterval(() => {
  const { status, searchedAt } = state.get();
  if (isIndexing(status) && progressOf(status) !== searchedAt) runSearch();
}, RESEARCH_WHILE_INDEXING_MS);

byId("settings", HTMLAnchorElement).addEventListener("click", (event) => {
  event.preventDefault();
  void api.runtime.openOptionsPage().then(close);
});
byId("feedback", HTMLAnchorElement).addEventListener("click", (event) => {
  event.preventDefault();
  void openFeedbackMail(api).then(close);
});
// openOptionsPage cannot jump to a section, so the settings page is asked to through storage.session.
const sectionLink = (section: Section): void => {
  byId(section, HTMLAnchorElement).addEventListener("click", (event) => {
    event.preventDefault();
    void Promise.resolve(api.storage.session?.set({ [SHOW_SECTION_KEY]: section }))
      .then(() => api.runtime.openOptionsPage())
      .then(close);
  });
};
SECTIONS.forEach(sectionLink);

input.addEventListener("input", () => {
  searchTyped();
  requestSuggestions();
});
// Moving the cursor to another word suggests for that word.
const CURSOR_KEYS: ReadonlySet<string> = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);
input.addEventListener("keyup", (event) => {
  if (CURSOR_KEYS.has(event.key)) requestSuggestions();
});
input.addEventListener("click", requestSuggestions);

const perform = (action: KeyAction): void => {
  const { selected, results } = state.get();
  switch (action.type) {
    case "move":
      select(moveSelection(selected, action.delta, results.length));
      return;
    case "open":
      tryOpen(selected, action.mode);
      return;
    case "close":
      close();
      return;
    case "complete":
      complete(suggestions.get().selected);
      return;
    case "suggestion":
      moveSuggestion(action.delta);
      return;
    case "sort":
      changeSort(nextSort(state.get().sort));
  }
};

input.addEventListener("keydown", (event) => {
  if (isPeekKey(event)) {
    if (!event.repeat) startPeek();
    return;
  }
  cancelPendingPeek();
  const action = actionForKey(event, state.get().openMode);
  if (!action) return;
  event.preventDefault();
  perform(action);
});

// Releasing Ctrl, or leaving the window, ends the preview.
window.addEventListener("keyup", (event) => {
  if (event.key === "Control") endPeek();
});
window.addEventListener("blur", endPeek);

// Account colors follow the accounts' order in the folder pane; tags have their own.
void Promise.all([
  api.accounts
    .list(false)
    .then((accounts) => {
      change({ colors: accountColors(accounts) });
    })
    .catch(() => undefined),
  api.messages.tags
    .list()
    .then((tags) => {
      change({ tagColors: new Map(tags.map((tag) => [tag.key, tag.color])) });
    })
    .catch(() => undefined),
]).then(() => {
  if (state.get().query !== null) render();
});

// Start where the user left off, with the old query selected so typing replaces it, in the order last chosen.
showSort();
setInputText(input, localStorage.getItem(LAST_QUERY) ?? "", "select");
input.focus();
runSearch();
requestSuggestions();
