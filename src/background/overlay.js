// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The search UI as an overlay: a small popup window centered over the
// Thunderbird window it was opened from. MailExtensions cannot draw inside
// Thunderbird's own window, so a separate, undecorated-as-possible window is
// the closest we get. It closes when it loses focus, like a quick-open box.

export const OVERLAY_WIDTH = 680;
export const OVERLAY_HEIGHT = 540;

/** Where to put a `width`×`height` window so it sits centered over `parent`. */
export const centeredOver = (parent, width, height) => {
  if (![parent?.left, parent?.top, parent?.width, parent?.height].every(Number.isFinite)) return {};
  return {
    left: Math.round(parent.left + (parent.width - width) / 2),
    top: Math.round(parent.top + (parent.height - height) / 2),
  };
};

export const createOverlay = ({ api, url, width = OVERLAY_WIDTH, height = OVERLAY_HEIGHT }) => {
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
