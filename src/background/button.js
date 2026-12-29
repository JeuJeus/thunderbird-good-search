// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Indexing progress on the toolbar button, without changing its size: its label
// stays put (manifest default_label), the ring of the magnifier in its icon
// fills up as indexing goes on (blue while crawling folders, grey while reading
// message text), and its tooltip tells the details. Once everything is indexed
// the icon is the plain one again.

const NAME = "Good Search";
const HEADER_COLOR = "#0a84ff";
const TEXT_COLOR = "#6b6a72";
export const BUTTON_THROTTLE_MS = 1000;
const ICON_PATH = "icons/icon.svg";
const ICON_SIZES = [16, 32];

const count = (n) => n.toLocaleString();
/** The share done, 0..0.99: never full before it is done. */
const fractionOf = (done, total) => Math.min(0.99, done / Math.max(1, total));
const percent = (fraction) => `${Math.floor(100 * fraction)}%`;

/** The tooltip line about the message text, or null when there is nothing to say yet. */
const textLine = (text) => {
  if (text?.state === "loading") return text.done ? `Loading the text index: ${count(text.done)} texts` : null;
  if (text?.state === "indexing") {
    return `Reading message text: ${count(text.done)} of ${count(text.total)} (${percent(fractionOf(text.done, text.total))})`;
  }
  if (text?.state === "ready" && text.total) return `Message text read: ${count(text.done)} of ${count(text.total)}`;
  return null;
};

/**
 * What the button shows for a status (the header index's, with the text
 * index's as `status.text`): `{ring, title}`. `ring` is `{color, fraction}`
 * while indexing (fraction null while loading: an empty ring), or null when done.
 */
export const buttonFor = (status) => {
  const { text } = status;
  const lines = [NAME];
  let ring = null;
  if (status.state === "loading") {
    lines.push("Loading the index…");
    ring = { color: HEADER_COLOR, fraction: null };
  } else if (status.state === "indexing") {
    const fraction = fractionOf(status.foldersDone, status.foldersTotal);
    lines.push(
      `Indexing folders: ${count(status.foldersDone)} of ${count(status.foldersTotal)} (${percent(fraction)})`,
    );
    ring = { color: HEADER_COLOR, fraction };
  } else if (text?.state === "loading") {
    ring = { color: TEXT_COLOR, fraction: null };
  } else if (text?.state === "indexing") {
    ring = { color: TEXT_COLOR, fraction: fractionOf(text.done, text.total) };
  }
  if (status.state !== "loading") lines.push(`${count(status.messages)} messages`);
  const about = textLine(text);
  if (about) lines.push(about);
  return { ring, title: lines.join("\n") };
};

/** A ring's look in whole percent, so the icon is only redrawn when that changes. */
const ringKey = (ring) =>
  ring ? `${ring.color}:${ring.fraction === null ? "-" : Math.floor(100 * ring.fraction)}` : "";

/**
 * Draw the magnifier at `size` px, its ring as a progress arc: a faint track,
 * and the share done in the ring's color from the top, clockwise.
 * Same geometry as icons/icon.svg (a 32×32 view box).
 */
export const drawIcon = (ctx, size, { color, fraction }) => {
  const scale = size / 32;
  const top = -Math.PI / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.lineCap = "round";
  ctx.strokeStyle = color;
  ctx.lineWidth = 3 * scale;
  ctx.globalAlpha = 0.3;
  ctx.beginPath();
  ctx.arc(13 * scale, 13 * scale, 8 * scale, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (fraction) {
    ctx.beginPath();
    ctx.arc(13 * scale, 13 * scale, 8 * scale, top, top + 2 * Math.PI * fraction);
    ctx.stroke();
  }
  ctx.strokeStyle = HEADER_COLOR;
  ctx.lineWidth = 3.5 * scale;
  ctx.beginPath();
  ctx.moveTo(19 * scale, 19 * scale);
  ctx.lineTo(28 * scale, 28 * scale);
  ctx.stroke();
};

const offscreenCanvas = (size) => new OffscreenCanvas(size, size);

/**
 * Keep the button up to date with `status()`; call update() when it may have
 * changed. `createCanvas(size)` gives a canvas to draw the icon on.
 */
export const createButton = ({
  api,
  status,
  throttleMs = BUTTON_THROTTLE_MS,
  createCanvas = offscreenCanvas,
  log = console.warn,
}) => {
  let shown = { icon: "", title: "" };
  let timer = null;

  const iconFor = (ring) => {
    if (!ring) return { path: ICON_PATH };
    const imageData = {};
    for (const size of ICON_SIZES) {
      const ctx = createCanvas(size).getContext("2d");
      drawIcon(ctx, size, ring);
      imageData[size] = ctx.getImageData(0, 0, size, size);
    }
    return { imageData };
  };

  const apply = async () => {
    timer = null;
    const { ring, title } = buttonFor(status());
    const icon = ringKey(ring);
    try {
      if (icon !== shown.icon) await api.action.setIcon(iconFor(ring));
      if (title !== shown.title) await api.action.setTitle({ title });
      shown = { icon, title };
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
