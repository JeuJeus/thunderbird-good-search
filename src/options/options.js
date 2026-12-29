// SPDX-License-Identifier: AGPL-3.0-or-later

import { SETTINGS_KEY, normalizeSettings, sameExclusions } from "../core/settings.js";
import { rowsOf, toggled, visibleRows, exclusionsInside, accountTypeOf } from "./rows.js";

const api = globalThis.messenger ?? globalThis.browser;
const body = document.getElementById("rows");
const statusLine = document.getElementById("status");

let accounts = [];
let settings = normalizeSettings();
// Keys of the expanded rows: none at first, so only the accounts show.
const expanded = new Set();

const checkbox = (row, which, label) => {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = row[which];
  box.disabled = which === "searched" ? row.searchLocked : row.textLocked;
  box.title = box.disabled ? "Set by a parent folder or account" : label;
  box.setAttribute("aria-label", `${label}: ${row.name}`);
  box.addEventListener("change", () => save(toggled(settings, row, which, box.checked)));
  const cell = document.createElement("td");
  cell.append(box);
  return cell;
};

const disclosure = (row) => {
  if (!row.hasChildren) {
    const spacer = document.createElement("span");
    spacer.className = "twisty";
    return spacer;
  }
  const open = expanded.has(row.key);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "twisty";
  button.textContent = open ? "▾" : "▸";
  button.setAttribute("aria-expanded", String(open));
  button.setAttribute("aria-label", `${open ? "Collapse" : "Expand"} ${row.name}`);
  button.addEventListener("click", () => {
    if (open) expanded.delete(row.key);
    else expanded.add(row.key);
    render();
  });
  return button;
};

/** The folder tree: how far a name cell is indented, at the top level and per level below. */
const NAME_PADDING_PX = 4;
const INDENT_PER_LEVEL_PX = 18;

const nameCell = (row, all) => {
  const cell = document.createElement("td");
  cell.className = "name";
  cell.style.paddingLeft = `${NAME_PADDING_PX + row.depth * INDENT_PER_LEVEL_PX}px`;
  const label = document.createElement("span");
  label.textContent = row.name;
  if (row.hasChildren) {
    label.className = "toggle";
    label.addEventListener("click", () => cell.querySelector("button.twisty").click());
  }
  cell.append(disclosure(row), label);
  const type = accountTypeOf(row.type);
  if (type) {
    const tag = document.createElement("span");
    // On server accounts, say that reading text downloads mail, while it does.
    const warn = type.remote && row.textRead;
    tag.className = `type${warn ? " remote" : ""}`;
    tag.textContent = warn ? `${type.label} · text downloads mail` : type.label;
    if (warn) tag.title = "Reading message text downloads the messages that are not stored offline.";
    cell.append(tag);
  }
  const hidden = row.hasChildren && !expanded.has(row.key) ? exclusionsInside(all, row) : 0;
  if (hidden) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = `${hidden} excluded inside`;
    cell.append(badge);
  }
  return cell;
};

const render = () => {
  const all = rowsOf(accounts, settings);
  body.replaceChildren(
    ...visibleRows(all, expanded).map((row) => {
      const tr = document.createElement("tr");
      tr.className = [row.depth === 0 ? "account" : "folder", row.searched ? "" : "off"].join(" ").trim();
      tr.append(
        nameCell(row, all),
        checkbox(row, "searched", "Search"),
        checkbox(row, "textRead", "Read message text"),
      );
      return tr;
    }),
  );
};

const save = async (next) => {
  const reindexes = !sameExclusions(settings, next);
  settings = next;
  render();
  try {
    await api.storage.local.set({ [SETTINGS_KEY]: settings });
    statusLine.textContent = reindexes ? "Saved. The index updates in the background." : "Saved.";
  } catch (error) {
    statusLine.textContent = `Could not save: ${error.message}`;
  }
};

api.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(SETTINGS_KEY in changes)) return;
  settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
  render();
  showOpenMode();
});

// --- opening: shortcut and default open mode ---------------------------------

const showOpenMode = () => {
  for (const radio of document.querySelectorAll('input[name="open-mode"]'))
    radio.checked = radio.value === settings.openMode;
};
document.getElementById("open-mode").addEventListener("change", (event) => {
  if (event.target.name === "open-mode") save({ ...settings, openMode: event.target.value });
});

const showShortcut = async () => {
  const commands = await api.commands.getAll().catch(() => []);
  const shortcut = commands.find((command) => command.name === "open-search")?.shortcut;
  document.getElementById("shortcut").textContent = shortcut || "none";
};
const changeButton = document.getElementById("change-shortcut");
// Thunderbird versions without openShortcutSettings get directions instead of a button.
if (api.commands.openShortcutSettings) {
  changeButton.hidden = false;
  changeButton.addEventListener("click", () => api.commands.openShortcutSettings());
} else {
  document.getElementById("shortcut-hint").hidden = false;
}
api.commands.onChanged?.addListener(showShortcut);
showShortcut();

const [stored, list] = await Promise.all([api.storage.local.get(SETTINGS_KEY), api.accounts.list(true)]);
settings = normalizeSettings(stored[SETTINGS_KEY]);
accounts = list;
render();
showOpenMode();
