// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The search UI as an overlay: a small popup window centered over the
// Thunderbird window it was opened from. MailExtensions cannot draw inside
// Thunderbird's own window, so a separate, undecorated-as-possible window is
// the closest we get. It closes when it loses focus, like a quick-open box.

/**
 * The overlay takes a share of the Thunderbird window it opens over, within
 * limits: big enough for long subjects and snippets, never a second full window.
 */
export const OVERLAY_LIMITS = {
  width: { share: 0.55, min: 760, max: 1040 },
  height: { share: 0.7, min: 600, max: 860 },
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** The overlay's size for a `parent` window; the minimum when its size is unknown. */
export const overlaySize = (parent, limits = OVERLAY_LIMITS) => {
  const along = (dimension) => {
    const { share, min, max } = limits[dimension];
    const extent = parent?.[dimension];
    return Number.isFinite(extent) ? Math.round(clamp(extent * share, min, max)) : min;
  };
  return { width: along("width"), height: along("height") };
};

/** Where to put a `width`×`height` window so it sits centered over `parent`. */
export const centeredOver = (parent, width, height) => {
  if (![parent?.left, parent?.top, parent?.width, parent?.height].every(Number.isFinite)) return {};
  return {
    left: Math.round(parent.left + (parent.width - width) / 2),
    top: Math.round(parent.top + (parent.height - height) / 2),
  };
};

/** `size(parent)` gives the overlay's `{width, height}` for the window it opens over. */
export const createOverlay = ({ api, url, size = overlaySize }) => {
  let overlayId = null;
  let parentId = null;
  let opening = null;
  let focused = false;

  const forget = () => {
    overlayId = null;
    focused = false;
  };

  const close = async () => {
    if (overlayId === null) return;
    const id = overlayId;
    forget();
    await api.windows.remove(id).catch(() => {});
  };

  const show = async () => {
    const parent = await api.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    parentId = parent?.id ?? null;
    const { width, height } = size(parent);
    const created = await api.windows.create({
      url,
      type: "popup",
      width,
      height,
      ...centeredOver(parent, width, height),
    });
    overlayId = created.id;
  };

  return {
    /** The Thunderbird window the overlay was opened over, for opening messages in. */
    parentWindowId: () => parentId,
    isOpen: () => overlayId !== null,

    /** Open the overlay, or close it if it is already open. */
    async toggle() {
      if (opening) return opening;
      if (overlayId !== null) return close();
      opening = show().finally(() => (opening = null));
      return opening;
    },

    close,

    /** Wire up the window events; call synchronously at background start-up. */
    register() {
      api.windows.onRemoved.addListener((id) => {
        if (id === overlayId) forget();
      });
      api.windows.onFocusChanged.addListener((id) => {
        if (overlayId === null) return;
        if (id === overlayId) focused = true;
        // Only once it has had focus: focus events race with window creation.
        else if (focused) close();
      });
    },
  };
};
