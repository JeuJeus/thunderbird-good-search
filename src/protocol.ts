// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the popup and the background script say to each other over the
// "search" port (background/endpoint.ts), and the indexing status they share.

import type { Highlighted } from "./core/display.ts";
import type { MessageRecord } from "./core/record.ts";
import type { Highlights } from "./core/search.ts";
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

/** A search result as the popup shows it: `snippet` is there when terms matched in the message text. */
export interface ResultItem {
  readonly record: MessageRecord;
  readonly highlights: Highlights;
  readonly snippet?: Highlighted;
}

/** popup → background */
export type PopupMessage =
  | { readonly type: "search"; readonly query: string; readonly seq: number; readonly limit?: number }
  | { readonly type: "suggest"; readonly query: string; readonly cursor: number; readonly seq: number };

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
  | { readonly type: "status"; readonly status: Status };
