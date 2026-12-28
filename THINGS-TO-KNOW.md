# Things to know

- **The shortcut only works inside Thunderbird.** It works in any Thunderbird window, but extensions cannot register OS-level hotkeys. Users can change it under Add-ons Manager → gear → Manage Extension Shortcuts.
- **The index rebuilds at every Thunderbird start.** Message ids are only valid for one session. The IndexedDB copy only covers suspension of the background page. An interrupted crawl resumes folder by folder. The crawl takes about 10 s, so caching across restarts was judged not worth it for now. The idea: key records by folder + `headerMessageId`, use the old copy first, refresh it in the background, and look up the current id when opening a result.
- **The overlay is a separate window, not drawn inside Thunderbird.** MailExtensions cannot add UI inside Thunderbird's main window. The search therefore opens as a small popup window centered over the current one. It may show a title bar, depending on the OS. On Wayland the compositor may ignore the requested position.
- **Deletions during a crawl can leave ghosts.** A message deleted while its folder is being crawled can linger in the index. Opening it then fails.
- **The text index costs memory and start-up time.** On 100k synthetic messages with ~200 distinct words each, it takes ~100 MB of memory and ~5 s to load at start. It loads in batches, and header search works meanwhile. The first full read of all texts takes much longer, depending on the mailbox. That hasn't been measured on real mail yet.
- **Text matching is by word start only.** `gard` does not find "Regard". Phrases are not checked for word order or adjacency.
- **A folder that fails to crawl loses its texts.** Clean-up runs once the header crawl is done. If a folder could not be listed, its messages' texts are dropped and read again later.
- **Broad queries are slowest.** Multi-word queries that match nearly everything, like `pr rep`, take up to ~80 ms per keystroke on 100k messages.
