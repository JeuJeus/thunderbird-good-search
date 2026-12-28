# thunderbird-good-search

A Thunderbird extension (MailExtension, Manifest V3) that makes search better. Requires Thunderbird 140 or newer.

Press **Alt+Shift+Space** (or click the toolbar button) to open a search box centered over the Thunderbird window. Start typing and get ranked, highlighted results across all accounts and folders as you type, fuzzy like fzf or VS Code's quick open.

## Usage

| Query                                           | Matches                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `inv mar`                                       | every word, fuzzily, anywhere: subject, sender, recipients, folder; or as a word start in the message text |
| `"project x"`                                   | the exact phrase                                                                                           |
| `from:anna` `f:anna`                            | sender                                                                                                     |
| `to:bob` `t:bob`                                | recipients (To, Cc, Bcc)                                                                                   |
| `subject:offer` `s:offer`                       | subject                                                                                                    |
| `in:archive` `folder:archive`                   | folder path                                                                                                |
| `body:iban` `b:iban`                            | message text only                                                                                          |
| `-newsletter` `-from:noreply`                   | excludes messages containing it                                                                            |
| `is:unread` `is:read` `is:flagged` `is:starred` | message state                                                                                              |

Matching ignores case and accents (`muller` finds `Müller`). Results rank by match quality, with a boost for recent mail. An empty query lists the newest messages.

Words of 3 or more characters are also looked up in the message text, by word start: `rad reg` finds "Radon Regard" in a mail's body. Each word may match the headers or the text. Header matches rank higher. Results that matched in the text show a snippet of it. In the text, `"radon regard"` needs both whole words, but not in that order. `-body:word` excludes messages with the word in their text.

| Key                                                          | Action                                            |
| ------------------------------------------------------------ | ------------------------------------------------- |
| `↑` `↓`, `Ctrl+N`/`Ctrl+P`, `Ctrl+J`/`Ctrl+K`, `PgUp`/`PgDn` | move the selection                                |
| `Enter` / click                                              | show the message in its folder                    |
| `Shift+Enter` / middle-click                                 | open it in a tab                                  |
| `Ctrl+Enter`                                                 | open it in a window                               |
| `Esc`                                                        | close (so does clicking anywhere outside the box) |

### Settings

Open them with **Settings** in the search window's footer, or in the Add-ons Manager under Good Search → **Options**. For every account and folder there are two switches:

- **Search** off leaves it out completely: not indexed, never found.
- **Text** off still finds its mail by subject, sender and recipients, but never reads the message text. Use this for IMAP accounts whose mail is not stored offline, where reading the text means downloading every message.

Both apply to all subfolders. The list starts with only the accounts; expand one to set its folders. A collapsed row shows how many folders inside it are excluded. Changes take effect right away: excluded mail drops out of the index, and newly included mail is crawled in the background.

Change the shortcut in the Add-ons Manager: gear icon → **Manage Extension Shortcuts**. It works in any Thunderbird window, but not system-wide: extensions cannot register OS-level hotkeys.

## How it works

- **Index.** The background script crawls the headers of every message (subject, sender, recipients, date, folder, flags) into an in-memory index. Thunderbird's change events (new, moved, copied, deleted, updated messages; folder changes) keep it current.
- **Text index.** In the background, the add-on reads the text of every message once (`messages.listInlineTextParts`; HTML-only mail through `messengerUtilities.convertToPlainText`), newest first and a few at a time. It keeps a word index of it in memory: for every word, the messages containing it (`src/core/body-index.js`). The words and the first 20,000 characters of each text, for snippets, are stored in IndexedDB under the message's Message-ID header. Unlike the header index, the text index therefore survives Thunderbird restarts: only new mail is read again. Texts of deleted messages are dropped once the header index is complete. The popup's status line shows the progress. IMAP messages that are not stored offline may be downloaded for this.
- **Persistence.** The index is mirrored to IndexedDB so it survives the background page being suspended. Thunderbird's message ids only last for one session, so a new Thunderbird session rebuilds the index. The crawl resumes folder by folder if it is interrupted.
- **Speed.** Matching uses allocation-free scoring, a prefilter over all fields at once, bounded top-k selection, and incremental narrowing (typing on only searches the previous matches). On 100,000 synthetic messages a keystroke takes roughly 5–40 ms; see `node scripts/bench.js`.

## Code layout

- `src/core/`: pure functions, with no Thunderbird APIs: normalization, fuzzy matching, the query language, ranking, display formatting.
- `src/background/`: the index service, crawler, live updates, storage and message opening. Thunderbird's API is injected, so tests use fakes (`test/fakes/`).
- `src/popup/`: the search UI. The background opens it as a popup window centered over the current Thunderbird window (`src/background/overlay.js`).

## Development

The extension's source is in `src/`.

### Tests

Tests use Node's built-in test runner and need no dependencies. Linting (ESLint) and formatting (Prettier) need `npm install` first. Node 22+.

```sh
npm test            # or: node --test
npm run test:watch
npm run lint        # ESLint
npm run format      # Prettier: rewrite; format:check only reports
npm run check       # lint, format check and tests, as CI runs them
node scripts/bench.js 100000
```

CI (`.github/workflows/ci.yml`) runs lint, format check, tests and the build on every push to main and every pull request.

### Loading it into Thunderbird for debugging

1. Open Thunderbird and go to **Tools → Developer Tools → Debug Add-ons**. You can also open the Add-ons Manager, click the gear icon and choose **Debug Add-ons**.
2. Click **Load Temporary Add-on…** and pick `src/manifest.json`.
3. A "Good Search" button now shows up in the toolbar. Click it, or press Alt+Shift+Space, to open the search window.
4. On the extension's entry on the debug page, click **Inspect** to open DevTools for the background script (console, debugger, network).
5. After you change something, click **Reload** on the same entry.

A temporary add-on is removed when Thunderbird restarts.

### Packaging

```sh
./scripts/build.sh   # -> dist/good-search-<version>.xpi
```

## License

Copyright (C) 2026 Julius Figge

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

SPDX-License-Identifier: AGPL-3.0-or-later

See [LICENSE](LICENSE) for the full text.
