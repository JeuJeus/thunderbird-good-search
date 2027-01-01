// SPDX-License-Identifier: AGPL-3.0-or-later

import { cell } from "../core/cell.ts";
import {
  SETTINGS_KEY,
  SHOW_SECTION_KEY,
  isOpenMode,
  normalizeSettings,
  sameExclusions,
  type Section,
  type Settings,
} from "../core/settings.ts";
import { messengerApi, type MailAccount } from "../thunderbird.ts";
import { openFeedbackMail } from "../ui/feedback.ts";
import { byId, el, setChecked, setHidden, setText } from "../ui/dom.ts";
import { rowsOf, toggled, visibleRows, exclusionsInside, accountTypeOf, type Row, type Switch } from "./rows.ts";

const api = messengerApi();
const body = byId("rows", HTMLTableSectionElement);
const statusLine = byId("status", HTMLElement);

interface OptionsState {
  readonly accounts: readonly MailAccount[];
  readonly settings: Settings;
  /** Keys of the expanded rows: none at first, so only the accounts show. */
  readonly expanded: ReadonlySet<string>;
}

const state = cell<OptionsState>({ accounts: [], settings: normalizeSettings(), expanded: new Set() });
const change = (changes: Partial<OptionsState>): void => {
  state.update((current) => ({ ...current, ...changes }));
};

const SWITCH_LABELS: Readonly<Record<Switch, string>> = { searched: "Search", textRead: "Read message text" };

const checkbox = (row: Row, which: Switch): HTMLTableCellElement => {
  const label = SWITCH_LABELS[which];
  const locked = which === "searched" ? row.searchLocked : row.textLocked;
  const box = el("input");
  box.setAttribute("type", "checkbox");
  setChecked(box, row[which]);
  box.toggleAttribute("disabled", locked);
  box.setAttribute("title", locked ? "Set by a parent folder or account" : label);
  box.setAttribute("aria-label", `${label}: ${row.name}`);
  box.addEventListener("change", () => {
    void save(toggled(state.get().settings, row, which, box.checked));
  });
  return el("td", "", [box]);
};

const toggleExpanded = (key: string): void => {
  const { expanded } = state.get();
  change({
    expanded: expanded.has(key) ? new Set([...expanded].filter((other) => other !== key)) : new Set([...expanded, key]),
  });
  render();
};

const disclosure = (row: Row): HTMLElement => {
  if (!row.hasChildren) return el("span", "twisty");
  const open = state.get().expanded.has(row.key);
  const button = el("button", "twisty", [open ? "▾" : "▸"]);
  button.setAttribute("type", "button");
  button.setAttribute("aria-expanded", String(open));
  button.setAttribute("aria-label", `${open ? "Collapse" : "Expand"} ${row.name}`);
  button.addEventListener("click", () => {
    toggleExpanded(row.key);
  });
  return button;
};

/** The folder tree: how far a name cell is indented, at the top level and per level below. */
const NAME_PADDING_PX = 4;
const INDENT_PER_LEVEL_PX = 18;

/** The account type, and on server accounts that reading text downloads mail, while it does. */
const typeTag = (row: Row): readonly HTMLSpanElement[] => {
  const type = accountTypeOf(row.type);
  if (!type) return [];
  const warn = type.remote && row.textRead;
  const tag = el("span", `type${warn ? " remote" : ""}`, [warn ? `${type.label} · text downloads mail` : type.label]);
  if (warn) tag.setAttribute("title", "Reading message text downloads the messages that are not stored offline.");
  return [tag];
};

/** While a row is collapsed: how many folders inside it have an exclusion of their own. */
const hiddenBadge = (row: Row, all: readonly Row[]): readonly HTMLSpanElement[] => {
  const hidden = row.hasChildren && !state.get().expanded.has(row.key) ? exclusionsInside(all, row) : 0;
  return hidden ? [el("span", "badge", [`${hidden} excluded inside`])] : [];
};

const nameCell = (row: Row, all: readonly Row[]): HTMLTableCellElement => {
  const label = el("span", row.hasChildren ? "toggle" : "", [row.name]);
  if (row.hasChildren) {
    label.addEventListener("click", () => {
      toggleExpanded(row.key);
    });
  }
  const cell = el("td", "name", [disclosure(row), label, ...typeTag(row), ...hiddenBadge(row, all)]);
  cell.style.setProperty("padding-left", `${NAME_PADDING_PX + row.depth * INDENT_PER_LEVEL_PX}px`);
  return cell;
};

const render = (): void => {
  const { accounts, settings, expanded } = state.get();
  const all = rowsOf(accounts, settings);
  body.replaceChildren(
    ...visibleRows(all, expanded).map((row) =>
      el("tr", [row.depth === 0 ? "account" : "folder", row.searched ? "" : "off"].join(" ").trim(), [
        nameCell(row, all),
        checkbox(row, "searched"),
        checkbox(row, "textRead"),
      ]),
    ),
  );
};

const save = async (next: Settings): Promise<void> => {
  const reindexes = !sameExclusions(state.get().settings, next);
  change({ settings: next });
  render();
  try {
    await api.storage.local.set({ [SETTINGS_KEY]: next });
    setText(statusLine, reindexes ? "Saved. The index updates in the background." : "Saved.");
  } catch (error) {
    setText(statusLine, `Could not save: ${error instanceof Error ? error.message : String(error)}`);
  }
};

// --- opening: shortcut and default open mode ---------------------------------

const showOpenMode = (): void => {
  document.querySelectorAll<HTMLInputElement>('input[name="open-mode"]').forEach((radio) => {
    setChecked(radio, radio.value === state.get().settings.openMode);
  });
};

const SECTIONS: readonly Section[] = ["help", "about"];
const isSection = (value: unknown): value is Section => SECTIONS.some((section) => section === value);

/** Scroll to the section the popup's Help or About link asked for, and take the request back. */
const showSectionIfAsked = async (): Promise<void> => {
  const session = api.storage.session;
  if (!session) return;
  const section = (await session.get(SHOW_SECTION_KEY))[SHOW_SECTION_KEY];
  if (!isSection(section)) return;
  await session.set({ [SHOW_SECTION_KEY]: null });
  byId(section, HTMLElement).scrollIntoView();
};

api.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes[SHOW_SECTION_KEY]?.newValue) void showSectionIfAsked();
  const changed = changes[SETTINGS_KEY];
  if (area !== "local" || !changed) return;
  change({ settings: normalizeSettings(changed.newValue) });
  render();
  showOpenMode();
});

byId("open-mode", HTMLElement).addEventListener("change", (event) => {
  const { target } = event;
  if (target instanceof HTMLInputElement && target.name === "open-mode" && isOpenMode(target.value)) {
    void save({ ...state.get().settings, openMode: target.value });
  }
});

const showShortcut = async (): Promise<void> => {
  const commands = await api.commands.getAll().catch(() => []);
  const shortcut = commands.find((command) => command.name === "open-search")?.shortcut;
  setText(byId("shortcut", HTMLElement), shortcut?.trim() ? shortcut : "none");
};

// Thunderbird versions without openShortcutSettings get directions instead of a button.
const { openShortcutSettings } = api.commands;
if (openShortcutSettings) {
  const changeButton = byId("change-shortcut", HTMLButtonElement);
  setHidden(changeButton, false);
  changeButton.addEventListener("click", () => {
    void openShortcutSettings();
  });
} else {
  setHidden(byId("shortcut-hint", HTMLElement), false);
}
api.commands.onChanged?.addListener(showShortcut);
void showShortcut();

// --- about: version and links ----------------------------------------------

setText(byId("version", HTMLElement), api.runtime.getManifest().version);
byId("feedback", HTMLAnchorElement).addEventListener("click", (event) => {
  event.preventDefault();
  void openFeedbackMail(api);
});

// Web links go to the default browser, not a Thunderbird tab; without the API the link opens as usual.
const { openDefaultBrowser } = api.windows;
if (openDefaultBrowser) {
  document.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href^='https:']") : null;
    const url = link?.getAttribute("href");
    if (!url) return;
    event.preventDefault();
    void openDefaultBrowser(url);
  });
}

const [stored, accounts] = await Promise.all([api.storage.local.get(SETTINGS_KEY), api.accounts.list(true)]);
change({ settings: normalizeSettings(stored[SETTINGS_KEY]), accounts });
render();
showOpenMode();
void showSectionIfAsked();
