// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The search UI as an overlay: a small popup window centered over the
// Thunderbird window it was opened from. MailExtensions cannot draw inside
// Thunderbird's own window, so a separate, undecorated-as-possible window is
// the closest we get. It closes when it loses focus, like a quick-open box.

import { cell } from "../core/cell.ts";
import type { Messenger, WindowInfo } from "../thunderbird.ts";

interface Limit {
  readonly share: number;
  readonly min: number;
  readonly max: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * The overlay takes a share of the Thunderbird window it opens over, within
 * limits: big enough for long subjects and snippets, never a second full window.
 */
export const OVERLAY_LIMITS: Readonly<Record<keyof Size, Limit>> = {
  width: { share: 0.55, min: 760, max: 1040 },
  height: { share: 0.7, min: 600, max: 860 },
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** The overlay's size for a `parent` window; the minimum when its size is unknown. */
export const overlaySize = (
  parent: WindowInfo | null | undefined,
  limits: Readonly<Record<keyof Size, Limit>> = OVERLAY_LIMITS,
): Size => {
  const along = (dimension: keyof Size): number => {
    const { share, min, max } = limits[dimension];
    const extent = parent?.[dimension];
    return extent !== undefined && Number.isFinite(extent) ? Math.round(clamp(extent * share, min, max)) : min;
  };
  return { width: along("width"), height: along("height") };
};

/** Where to put a `width`×`height` window so it sits centered over `parent`. */
export const centeredOver = (
  parent: WindowInfo | null | undefined,
  width: number,
  height: number,
): { readonly left?: number; readonly top?: number } => {
  const { left, top, width: parentWidth, height: parentHeight } = parent ?? {};
  if (left === undefined || top === undefined || parentWidth === undefined || parentHeight === undefined) return {};
  if (![left, top, parentWidth, parentHeight].every(Number.isFinite)) return {};
  return {
    left: Math.round(left + (parentWidth - width) / 2),
    top: Math.round(top + (parentHeight - height) / 2),
  };
};

export interface Overlay {
  /** The Thunderbird window the overlay was opened over, for opening messages in. */
  readonly parentWindowId: () => number | null;
  readonly isOpen: () => boolean;
  /** Open the overlay, or close it if it is already open. */
  readonly toggle: () => Promise<void>;
  readonly close: () => Promise<void>;
  /** Wire up the window events; call synchronously at background start-up. */
  readonly register: () => void;
}

interface OverlayState {
  readonly overlayId: number | null;
  readonly parentId: number | null;
  readonly opening: Promise<void> | null;
  /** Whether the overlay has had focus: only then does losing it close the overlay. */
  readonly focused: boolean;
}

/** The window calls the overlay makes. */
export interface OverlayApi {
  readonly windows: Pick<Messenger["windows"], "getLastFocused" | "create" | "remove" | "onRemoved" | "onFocusChanged">;
}

/** `size(parent)` gives the overlay's `{width, height}` for the window it opens over. */
export const createOverlay = ({
  api,
  url,
  size = overlaySize,
}: {
  readonly api: OverlayApi;
  readonly url: string;
  readonly size?: (parent: WindowInfo | null) => Size;
}): Overlay => {
  const state = cell<OverlayState>({ overlayId: null, parentId: null, opening: null, focused: false });
  const change = (changes: Partial<OverlayState>): void => {
    state.update((current) => ({ ...current, ...changes }));
  };

  const close = async (): Promise<void> => {
    const id = state.get().overlayId;
    if (id === null) return;
    change({ overlayId: null, focused: false });
    await api.windows.remove(id).catch(() => undefined);
  };

  const show = async (): Promise<void> => {
    const parent = await api.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null);
    const { width, height } = size(parent);
    const created = await api.windows.create({
      url,
      type: "popup",
      width,
      height,
      ...centeredOver(parent, width, height),
    });
    change({ parentId: parent?.id ?? null, overlayId: created.id ?? null });
  };

  return {
    parentWindowId: () => state.get().parentId,
    isOpen: () => state.get().overlayId !== null,

    toggle() {
      const { opening, overlayId } = state.get();
      if (opening) return opening;
      if (overlayId !== null) return close();
      const shown = show().finally(() => {
        change({ opening: null });
      });
      change({ opening: shown });
      return shown;
    },

    close,

    register() {
      api.windows.onRemoved.addListener((id) => {
        if (id === state.get().overlayId) change({ overlayId: null, focused: false });
      });
      api.windows.onFocusChanged.addListener((id) => {
        const { overlayId, focused } = state.get();
        if (overlayId === null) return;
        if (id === overlayId) change({ focused: true });
        // Only once it has had focus: focus events race with window creation.
        else if (focused) void close();
      });
    },
  };
};
