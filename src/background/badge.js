// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Indexing progress on the toolbar button: a badge with the percentage done
// (blue while crawling headers, grey while reading message text) and a tooltip
// that says what is going on. No badge once everything is indexed.

const NAME = "Good Search";
const HEADER_COLOR = "#0a84ff";
const TEXT_COLOR = "#6b6a72";
export const BADGE_THROTTLE_MS = 1000;

const count = (n) => n.toLocaleString();
const percent = (done, total) => `${Math.min(99, Math.floor((100 * done) / Math.max(1, total)))}%`;

/**
 * What the button shows for a status (as endpoint.js sends it: the header
 * index's, with the text index's as `status.text`): `{text, color, title}`.
 */
export const badgeFor = (status) => {
  const { text } = status;
  if (status.state === "loading") return { text: "…", color: HEADER_COLOR, title: `${NAME}: loading the index` };
  if (status.state === "indexing") {
    return {
      text: percent(status.foldersDone, status.foldersTotal),
      color: HEADER_COLOR,
      title: `${NAME}: indexing folder ${count(status.foldersDone)} of ${count(status.foldersTotal)} (${count(status.messages)} messages)`,
    };
  }
  if (text?.state === "loading") {
    return { text: "…", color: TEXT_COLOR, title: `${NAME}: loading the text index (${count(text.done)} texts)` };
  }
  if (text?.state === "indexing") {
    return {
      text: percent(text.done, text.total),
      color: TEXT_COLOR,
      title: `${NAME}: reading message text, ${count(text.done)} of ${count(text.total)}`,
    };
  }
  return { text: "", color: HEADER_COLOR, title: `${NAME}: ${count(status.messages)} messages` };
};

/** Keep the button up to date with `status()`; call update() when it may have changed. */
export const createBadge = ({ api, status, throttleMs = BADGE_THROTTLE_MS, log = console.warn }) => {
  let shown = {};
  let timer = null;

  const apply = async () => {
    timer = null;
    const next = badgeFor(status());
    try {
      if (next.text !== shown.text) await api.action.setBadgeText({ text: next.text });
      if (next.color !== shown.color) await api.action.setBadgeBackgroundColor({ color: next.color });
      if (next.title !== shown.title) await api.action.setTitle({ title: next.title });
      shown = next;
    } catch (error) {
      log("[good-search] could not update the toolbar button:", error);
    }
  };

  return {
    update() {
      timer ??= setTimeout(apply, throttleMs);
    },
    /** Apply the current status now (for tests and the first paint). */
    flush() {
      clearTimeout(timer);
      return apply();
    },
  };
};
