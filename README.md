# Good Search for Thunderbird

[![CI](https://github.com/JeuJeus/thunderbird-good-search/actions/workflows/ci.yml/badge.svg)](https://github.com/JeuJeus/thunderbird-good-search/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![Thunderbird 140+](https://img.shields.io/badge/Thunderbird-140%2B-0a84ff?logo=thunderbird&logoColor=white)](https://www.thunderbird.net)
[![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](tsconfig.base.json)
[![Node 26+](https://img.shields.io/badge/Node-26%2B-5fa04e?logo=nodedotjs&logoColor=white)](package.json)
[![Code style: Prettier](https://img.shields.io/badge/code_style-Prettier-f7b93e?logo=prettier&logoColor=white)](https://prettier.io)
[![Linted with ESLint](https://img.shields.io/badge/linted_with-ESLint-4b32c3?logo=eslint&logoColor=white)](eslint.config.ts)

Thunderbird's search matches exact words only, and searches across folders only in a separate tab, after you press Enter. Good Search indexes every account locally and shows ranked, typo-tolerant results as you type: about 5–40 ms per key, even on 100k messages.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.gif" />
  <img alt="Typing &quot;clock from:em&quot;: results update on every key, Tab takes a suggested sender, holding Ctrl previews a message, Enter opens it" src="docs/demo-light.gif" />
</picture>

**Everything stays local, and no AI is involved:** the add-on sends nothing anywhere. It can only read accounts, messages and tags, and store its index.

## Install

- Requires Thunderbird 140+.
- From [addons.thunderbird.net](https://addons.thunderbird.net/thunderbird/addon/good-search/), or build the `.xpi` yourself (see [Development](#development)).

## Usage

Press **Alt+Shift+Space** (in Thunderbird windows, not system-wide; change it under Add-ons Manager → gear → **Manage Extension Shortcuts**) or click the toolbar button. While indexing, the button's icon shows a progress ring with the percentage: blue for folders, grey for message text; hover it for details.

### Search

| Query                                   | Matches                                                          |
| --------------------------------------- | ---------------------------------------------------------------- |
| `inv mar`                               | each word fuzzily in the headers, or as a word start in the text |
| `"project x"`                           | exact phrase                                                     |
| `from:` `f:`                            | sender                                                           |
| `to:` `t:`                              | recipients (To, Cc, Bcc)                                         |
| `subject:` `s:`                         | subject                                                          |
| `in:` `folder:`                         | account and folder path: `in:work/inbox`                         |
| `body:` `b:`                            | message text, attachment names and PDF text only                 |
| `tag:`                                  | tag name                                                         |
| `inv*2025` `from:*@example.com` `*gard` | `*` for any text; in the message text within one word            |
| `-word` `-from:noreply`                 | exclude                                                          |
| `is:unread` `is:read` `is:flagged`      | message state (`is:starred` = `is:flagged`)                      |
| `has:attachment`                        | has a file attached (known once its text is read)                |
| `after:2025-01` `before:2025-03-15`     | date, local time: from that year, month or day on, or before it  |
| `newer:30d` `older:6m`                  | age in days, weeks, months or years (`d` `w` `m` `y`)            |

- Suggestions below the box complete keys and values (senders, folders, tags, dates) as you type.
- Case and accents are ignored: `muller` finds `Müller`, `strasse` finds `Straße`.
- Free words need 3+ characters to be looked up in the message text. Attachment names count as message text (`contract.pdf`), and so does the text of PDF attachments: a snippet from one shows 📎 and the file name.
- Each result shows its account, marked with a color dot per account.
- Header matches and recent mail rank higher; mail in Trash and Junk (and their subfolders) ranks lower. An empty query lists the newest mail.
- Sort by best match, newest or oldest first with the menu next to the box; the choice is remembered.

### Keys

| Key                                       | Action                                         |
| ----------------------------------------- | ---------------------------------------------- |
| `↑` `↓` `Ctrl+N/P` `Ctrl+J/K` `PgUp/PgDn` | move                                           |
| `Enter` / click                           | show in its folder, or open as set in Settings |
| `Shift+Enter` / middle-click              | open in a tab                                  |
| `Ctrl+Enter`                              | open in a window                               |
| hold `Ctrl`                               | preview the highlighted message's stored text  |
| `Tab` / click a suggestion                | complete                                       |
| `Alt+↑` `Alt+↓`                           | choose a suggestion                            |
| `Alt+S`                                   | next sort                                      |
| `Esc` / click outside                     | close                                          |

## Settings

Open **Settings** in the search window's footer.

- **Opening:** shows the shortcut, and sets what `Enter` and a click do: show in folder, open in a tab or a window. If that is a tab, `Shift+Enter` shows the folder instead; if a window, `Ctrl+Enter` does.
- **Accounts and folders** (inherited by subfolders):
  - **Search** off: not indexed, never found.
  - **Text** off: found by its headers, but the message text and its PDF attachments are never read.
  - Server accounts (IMAP, News, Exchange) are marked while **Text** is on.
- **How to search** (**Help** in the search window's footer): the query and key tables above.
- **About** (also in the search window's footer): what it does, its limits, version, license, links to the source code and the listing.
- **Feedback** (in About and the footer): a new mail to the author with the add-on, Thunderbird and OS versions filled in; nothing goes out until you send it.

## Good to know

- **IMAP, News, Exchange:** reading message text downloads messages that are not stored offline, and their PDF attachments. Turn **Text** off for such accounts if that is a problem.
- **PDF attachments:** up to 3 per message, up to 5 MB each, the first 100 pages. Scans without a text layer (no OCR) and password-protected PDFs are skipped. Text stored before PDFs were read is read again once, only for messages with a PDF attached.
- **First start:** the first index takes seconds to build. Both indexes are kept across restarts: search works at once, while the header index is refreshed in the background and only new mail is read again.
- **Encrypted mail** (OpenPGP, S/MIME) is found by its headers only: its text is never decrypted, read or stored, and `has:attachment` does not see its files.
- More limitations and design notes: [THINGS-TO-KNOW.md](THINGS-TO-KNOW.md).

## Compared

As researched in January 2027.  
Thunderbird = its Quick Filter, Search Messages and global search together.  
✅ yes · ◐ partly · ❌ no

|                         | Good Search   | Thunderbird     | Mail Search for TB | OmniSearch    | Expression Search NG | Gmail          | Outlook        |
| ----------------------- | ------------- | --------------- | ------------------ | ------------- | -------------------- | -------------- | -------------- |
| **Kind**                | **TB add-on** | **TB built in** | **TB add-on**      | **TB add-on** | **TB add-on**        | **other mail** | **other mail** |
| All folders at once     | ✅            | ✅              | ✅                 | ✅            | ◐                    | ✅             | ✅             |
| Results as you type     | ✅            | ◐ one folder    | ✅                 | ✅            | ❌                   | ◐              | ◐              |
| Typo tolerance          | ✅            | ❌              | ❌                 | ✅            | ◐ 3 fields           | ❌             | ❌             |
| Ranked by relevance     | ✅            | ◐               | ✅                 | ✅            | ❌                   | ✅             | ✅             |
| Query language          | ✅            | ◐ forms         | ✅                 | ◐             | ✅                   | ✅             | ✅             |
| `OR`                    | ❌            | ✅              | ✅                 | ❌            | ◐                    | ✅             | ✅             |
| Attachment text         | ◐ PDF         | ❌              | ✅ PDF, Office     | ❌            | ❌                   | ✅             | ✅             |
| Bulk actions on results | ❌            | ✅              | ✅                 | ❌            | ✅                   | ✅             | ✅             |
| Fully local             | ✅            | ✅              | ✅                 | ✅            | ✅                   | ❌             | ❌             |

Why some ❌ stay that way (one job, done well: search):

- **`OR`:** adds complexity to the query language and ranking for little gain.
- **Office text:** won't do: far more formats and quirks than PDF, each another parser for untrusted files (complexity, attack surface, dependencies).
- **Bulk actions:** kept out on purpose (KISS). Use Thunderbird's own search for them.

## How it works

- The background script crawls every message's headers into an in-memory index and follows Thunderbird's change events.
- It reads each message's text once, newest first, into a word index, and the text of its PDF attachments with [pdf.js](https://mozilla.github.io/pdf.js/) in a worker. Words, a snapshot of the word index (for a fast start) and the first 20,000 characters of each text (for snippets) are stored locally in the add-on's storage.
- Fuzzy matching with a prefilter, top-k selection and incremental narrowing.

## Development

```sh
npm install
npm run check          # type check, lint, format check, tests, add-on lint (as CI)
npm run format         # apply Prettier
npm run build          # -> build/ (compiled add-on) and dist/good-search-<version>.xpi
npm run dev            # keep build/ up to date while editing
npm run lint:addon     # build, then check it as addons.thunderbird.net does
npm run e2e            # build, then test it in a real Thunderbird 140 ESR (-- esr, -- latest: newest); Linux, needs xvfb
npm run screenshot     # -> docs/screenshot-{light,dark}.png, from dummy mail (needs Chromium)
npm run gif            # -> docs/demo-{light,dark}.gif, typing a search in the same popup (needs Chromium, ffmpeg)
npm run icons          # -> docs/icon-{32,64,128}.png, from src/icons/ (needs rsvg-convert)
```

- Written in strict TypeScript; Node 26+ (current LTS) runs the tests directly, `tsc` compiles `src/` into `build/` (readable JavaScript, nothing bundled or minified); pdf.js is copied in as released.
- Lint limits: complexity, magic numbers, short names, and a functional style (no `let`, no mutation); the few modules that change data in place for speed are listed in `eslint.config.ts`.
- To debug, run `npm run dev`, then **Tools → Developer Tools → Debug Add-ons → Load Temporary Add-on…** and pick `build/manifest.json` (not `src/`: it holds no JavaScript); **Inspect** opens the background console, **Reload** applies a change.

Code: `src/core/` pure logic (matching, query language, ranking), `src/background/` index and Thunderbird APIs, `src/popup/` and `src/options/` the UI, `src/thunderbird.ts` the typed Thunderbird API.

## License

[AGPL-3.0-or-later](LICENSE)
