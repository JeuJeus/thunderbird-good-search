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

/** Icons smaller than this show no number: it could not be read. */
const MIN_LABEL_SIZE = 24;

/** The number shown in the icon: whole percent done, or "…" while loading. */
export const iconLabel = ({ fraction }) => (fraction === null ? "…" : String(Math.floor(100 * fraction)));

/**
 * Draw the indexing icon at `size` px (a 32×32 grid, scaled): a ring around
 * the edge, filled in the ring's color from the top, clockwise, by the share
 * done, around a disk in that color showing the percentage in white, readable
 * on light and dark toolbars alike. Below MIN_LABEL_SIZE px digits cannot be
 * read: the ring is drawn thicker there, around a plain disk.
 */
export const drawIcon = (ctx, size, ring) => {
  const scale = size / 32;
  const labeled = size >= MIN_LABEL_SIZE;
  const center = 16 * scale;
  const top = -Math.PI / 2;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = ring.color;
  ctx.fillStyle = ring.color;
  ctx.lineWidth = (labeled ? 3.5 : 5) * scale;
  ctx.lineCap = "butt";
  const radius = (labeled ? 14 : 13) * scale;

  ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.arc(center, center, radius, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (ring.fraction) {
    ctx.beginPath();
    ctx.arc(center, center, radius, top, top + 2 * Math.PI * ring.fraction);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(center, center, (labeled ? 10.5 : 7) * scale, 0, 2 * Math.PI);
  ctx.fill();
  if (!labeled) return;

  const label = iconLabel(ring);
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Two digits fill the disk; one digit gets the same size, not a bigger one.
  ctx.font = `bold ${Math.round((label.length > 1 ? 12 : 13) * scale)}px sans-serif`;
  ctx.fillText(label, center, center + 0.5 * scale);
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
