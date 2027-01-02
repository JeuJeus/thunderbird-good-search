// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the popup and the background script say to each other over the
// "search" port (background/endpoint.ts), and the indexing status they share.

import type { MessageRecord } from "./core/record.ts";
import type { Highlights } from "./core/search.ts";
import type { Snippet } from "./core/snippet.ts";
import type { Sort } from "./core/sort.ts";
import type { Suggestion } from "./core/suggest.ts";

export type IndexState = "loading" | "indexing" | "ready";

/** How far the header index is: crawling folders, then ready. */
export interface HeaderStatus {
  readonly state: IndexState;
  readonly messages: number;
  readonly foldersDone: number;
  readonly foldersTotal: number;
}

/** How far the text index is: loading stored texts, then reading the missing ones. */
export interface TextStatus {
  readonly state: IndexState;
  readonly done: number;
  readonly total: number;
}

export interface Status extends HeaderStatus {
  readonly text?: TextStatus;
}

/** A search result as the popup shows it: `snippet` is there when terms matched in the message text or an attachment's. */
export interface ResultItem {
  readonly record: MessageRecord;
  readonly highlights: Highlights;
  readonly snippet?: Snippet;
}

/** popup → background */
export type PopupMessage =
  | {
      readonly type: "search";
      readonly query: string;
      readonly seq: number;
      readonly limit?: number;
      /** The order of the results; by default the best matches first. */
      readonly sort?: Sort;
    }
  | { readonly type: "suggest"; readonly query: string; readonly cursor: number; readonly seq: number }
  /** The stored text of message `id`, with what `query` matches in it marked. */
  | { readonly type: "preview"; readonly id: number; readonly query: string; readonly seq: number };

/** background → popup */
export type BackgroundMessage =
  | {
      readonly type: "results";
      readonly seq: number;
      readonly query: string;
      readonly total: number;
      /** `total` may count matches that turn out not to match: show it as "up to". */
      readonly approximate?: boolean;
      readonly results: readonly ResultItem[];
      readonly status: Status;
    }
  | {
      readonly type: "suggestions";
      readonly seq: number;
      readonly start: number;
      readonly end: number;
      readonly items: readonly Suggestion[];
    }
  | {
      readonly type: "preview";
      readonly seq: number;
      readonly id: number;
      /** The stored text, null if there is none (Text off, or not read yet). */
      readonly text: string | null;
      /** Where `query` matches in `text`. */
      readonly positions: readonly number[];
      /** Only the start of the text is stored. */
      readonly truncated: boolean;
    }
  | { readonly type: "status"; readonly status: Status };
