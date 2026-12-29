// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Indexing progress on the toolbar button, without changing its size: its label
// stays put (manifest default_label), its icon turns into a progress ring with
// the percentage in the middle (blue while crawling folders, grey while reading
// message text), and its tooltip tells the details. Once everything is indexed
// the icon is the plain magnifier again.

const NAME = "Good Search";
const HEADER_COLOR = "#0a84ff";
const TEXT_COLOR = "#6b6a72";
export const BUTTON_THROTTLE_MS = 1000;
const ICON_PATH = "icons/icon.svg";
/** The toolbar icon's size in px, drawn at it and twice it (for high-resolution screens). */
const TOOLBAR_ICON_PX = 16;
const ICON_SIZES = [TOOLBAR_ICON_PX, 2 * TOOLBAR_ICON_PX];
const PERCENT = 100;
/** The most the share done gets before it is done: 99%, never a full ring that is not. */
const MAX_FRACTION_BEFORE_DONE = 0.99;

const count = (number) => number.toLocaleString();
/** The share done, 0..MAX_FRACTION_BEFORE_DONE. */
const fractionOf = (done, total) => Math.min(MAX_FRACTION_BEFORE_DONE, done / Math.max(1, total));
const wholePercent = (fraction) => Math.floor(PERCENT * fraction);
const percent = (fraction) => `${wholePercent(fraction)}%`;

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
const ringKey = (ring) => (ring ? `${ring.color}:${ring.fraction === null ? "-" : wholePercent(ring.fraction)}` : "");

/** Icons smaller than this show no number: it could not be read. */
const MIN_LABEL_SIZE = 24;

/** The number shown in the icon: whole percent done, or "…" while loading. */
export const iconLabel = ({ fraction }) => (fraction === null ? "…" : String(wholePercent(fraction)));

/** The icon is designed on a grid of this many px, and scaled to each size. */
const ICON_GRID = 32;
const FULL_TURN = 2 * Math.PI;
const TOP = -Math.PI / 2;
/** The ring's part still to do is drawn this opaque. */
const TRACK_ALPHA = 0.35;
/** In grid px: with a number, and at small sizes without one (a thicker ring, a smaller disk). */
const SHAPES = {
  labeled: { ringWidth: 3.5, ringRadius: 14, diskRadius: 10.5 },
  plain: { ringWidth: 5, ringRadius: 13, diskRadius: 7 },
};
/** Two digits fill the disk; one digit gets the same size, not a bigger one. */
const LABEL_FONT_SIZE = { oneDigit: 13, more: 12 };
/** Digits sit this much lower than the center, to look centered. */
const LABEL_DROP = 0.5;
const LABEL_COLOR = "#fff";

/**
 * Draw the indexing icon on `canvas`, `size` px square: a ring around the edge,
 * filled in the ring's color from the top, clockwise, by the share done, around
 * a disk in that color showing the percentage in white, readable on light and
 * dark toolbars alike. Below MIN_LABEL_SIZE px digits cannot be read: the ring
 * is drawn thicker there, around a plain disk. Returns the drawing context.
 */
export const drawIcon = (canvas, size, ring) => {
  const ctx = canvas.getContext("2d");
  const scale = size / ICON_GRID;
  const labeled = size >= MIN_LABEL_SIZE;
  const shape = labeled ? SHAPES.labeled : SHAPES.plain;
  const center = (ICON_GRID / 2) * scale;
  const radius = shape.ringRadius * scale;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = ring.color;
  ctx.fillStyle = ring.color;
  ctx.lineWidth = shape.ringWidth * scale;
  ctx.lineCap = "butt";

  ctx.globalAlpha = TRACK_ALPHA;
  ctx.beginPath();
  ctx.arc(center, center, radius, 0, FULL_TURN);
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (ring.fraction) {
    ctx.beginPath();
    ctx.arc(center, center, radius, TOP, TOP + FULL_TURN * ring.fraction);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(center, center, shape.diskRadius * scale, 0, FULL_TURN);
  ctx.fill();
  if (!labeled) return ctx;

  const label = iconLabel(ring);
  ctx.fillStyle = LABEL_COLOR;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontSize = label.length > 1 ? LABEL_FONT_SIZE.more : LABEL_FONT_SIZE.oneDigit;
  ctx.font = `bold ${Math.round(fontSize * scale)}px sans-serif`;
  ctx.fillText(label, center, center + LABEL_DROP * scale);
  return ctx;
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
    const imageOf = (size) => drawIcon(createCanvas(size), size, ring).getImageData(0, 0, size, size);
    return { imageData: Object.fromEntries(ICON_SIZES.map((size) => [size, imageOf(size)])) };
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
