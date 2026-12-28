# thunderbird-good-search

A Thunderbird extension (MailExtension, Manifest V3) that makes search better. Requires Thunderbird 128 or newer.

## Development

The extension's source is in `src/`.

### Loading it into Thunderbird for debugging

1. Open Thunderbird and go to **Tools → Developer Tools → Debug Add-ons**. You can also open the Add-ons Manager, click the gear icon and choose **Debug Add-ons**.
2. Click **Load Temporary Add-on…** and pick `src/manifest.json`.
3. A "Good Search" button now shows up in the toolbar. Click it to open the popup.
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
