// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Helpers the end-to-end steps (steps.ts) use inside Thunderbird, in chrome
// scope: find the popup, press keys, search, read errors. They never run in
// Node: ../chrome.ts sends the source of every export here ahead of each step,
// so a helper may use only other exports of this file, Thunderbird's globals
// (globals.d.ts) and its own parameters. Values are sent as JSON.
//
// Keys are sent with nsITextInputProcessor, so they go through Thunderbird's
// own key handling, shortcuts included. Reading the popup's page needs the
// add-on to run in Thunderbird's main process (extensions.webextensions.remote
// false); steps that only press keys and look at windows work either way.

export const ADDON_ID = "good-search@jeujeus.de";
/** The id of the <keyset> Thunderbird adds for the add-on's shortcut. */
export const KEYSET = `ext-keyset-id-${ADDON_ID.replace(/[@.]/g, "_")}`;

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Call `fn` until it gives something truthy or `ms` have passed; what it gave last. */
export const until = async <T>(fn: () => T | Promise<T>, ms = 20000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value || Date.now() > end) return value;
    await sleep(200);
  }
};

export const mainWin = (): any => Services.wm.getMostRecentWindow("mail:3pane");

/** Every <browser> in every window, and the ones inside those (the popup's page sits in one). */
export const allBrowsers = function* (): Generator<any> {
  for (const win of Services.wm.getEnumerator(null)) {
    for (const browser of win.document.querySelectorAll("browser")) {
      yield browser;
      for (const inner of browser.contentDocument?.querySelectorAll?.("browser") ?? []) yield inner;
    }
  }
};

export const findBrowser = (suffix: string): any => {
  for (const browser of allBrowsers()) if (browser.currentURI?.spec.endsWith(suffix)) return browser;
  return null;
};

export const popupBrowser = (): any => findBrowser("/popup/popup.html");
export const popupDoc = (): any => popupBrowser()?.contentDocument ?? null;
export const text = (element: any): string =>
  String(element?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();

export const KEY_CODES: Readonly<Record<string, number>> = {
  " ": 32,
  Enter: 13,
  Escape: 27,
  ArrowDown: 40,
  ArrowUp: 38,
  Tab: 9,
  Control: 17,
};

export interface Modifiers {
  readonly alt?: boolean;
  readonly shift?: boolean;
  readonly ctrl?: boolean;
}

/** Press and release the key `name` in `win`, with `mods` held. */
export const key = (win: any, name: string, mods: Modifiers = {}): void => {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(win);
  const held = (
    [
      ["Alt", mods.alt],
      ["Shift", mods.shift],
      ["Control", mods.ctrl],
    ] as const
  )
    .filter(([, on]) => on)
    .map(([modifier]) => modifier);
  const codeOf = (pressed: string): string => {
    if (pressed === " ") return "Space";
    if (["Alt", "Shift", "Control"].includes(pressed)) return `${pressed}Left`;
    return pressed.length === 1 ? `Key${pressed.toUpperCase()}` : pressed;
  };
  const event = (pressed: string): any =>
    new win.KeyboardEvent("", {
      key: pressed,
      code: codeOf(pressed),
      keyCode: KEY_CODES[pressed] ?? (pressed.length === 1 ? pressed.toUpperCase().charCodeAt(0) : 0),
    });
  held.forEach((modifier) => tip.keydown(event(modifier)));
  tip.keydown(event(name));
  tip.keyup(event(name));
  [...held].reverse().forEach((modifier) => tip.keyup(event(modifier)));
};

export const typeText = (win: any, value: string): void => {
  for (const char of value) key(win, char);
};

export const pressShortcut = async (): Promise<void> => {
  const win = mainWin();
  win.focus();
  await sleep(300);
  key(win, " ", { alt: true, shift: true });
};

/** Open the popup with the shortcut, trying a few times; whether it is open. */
export const openPopup = async (): Promise<boolean> => {
  for (let i = 0; i < 5 && !popupBrowser(); i++) {
    await pressShortcut();
    await until(popupBrowser, 3000);
  }
  await sleep(1500);
  return Boolean(popupBrowser());
};

export interface Result {
  readonly subject: string;
  /** The highlighted part of the subject. */
  readonly marked: string;
  readonly snippet: string | null;
}

export interface Searched {
  readonly status: string;
  readonly results: readonly Result[];
}

export const results = (doc: any): readonly Result[] =>
  [...doc.querySelectorAll("#results > li.result")].map((item: any) => ({
    subject: text(item.querySelector(".subject")),
    marked: [...item.querySelectorAll(".subject mark")].map(text).join(""),
    snippet: text(item.querySelector(".snippet")) || null,
  }));

/** Type `query` into the open popup: the status line and the results. */
export const search = async (query: string): Promise<Searched> => {
  const doc = popupDoc();
  const input = doc.getElementById("query");
  input.focus();
  input.value = query;
  input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  await sleep(900);
  return { status: text(doc.getElementById("status")), results: results(doc) };
};

/** `value` without the add-on's random moz-extension:// host. */
export const strip = (value: unknown): string => String(value).replace(/moz-extension:\/\/[^/]+/g, "moz-extension://…");

/** Script errors from the add-on's pages so far. */
export const addonErrors = (): readonly string[] =>
  Services.console
    .getMessageArray()
    .filter(
      (message: any) =>
        message instanceof Ci.nsIScriptError && String(message.sourceName ?? "").startsWith("moz-extension:"),
    )
    .map((message: any) =>
      strip(`${message.errorMessage.slice(0, 300)} @ ${message.sourceName}:${String(message.lineNumber)}`),
    );

/** What the add-on logged so far. */
export const addonLog = (): readonly string[] =>
  Cc["@mozilla.org/consoleAPI-storage;1"]
    .getService(Ci.nsIConsoleAPIStorage)
    .getEvents()
    .filter((entry: any) => String(entry.filename ?? "").startsWith("moz-extension:"))
    .map((entry: any) =>
      strip(
        `${entry.level}: ${entry.arguments
          .map((part: any) => (typeof part === "string" ? part : (part?.message ?? String(part))))
          .join(" ")}`,
      ),
    );

export const subjectOf = (header: any): string | null => header?.mime2DecodedSubject ?? null;

/** Close the Add-ons Manager tab, if one is open. */
export const closeAddonsManager = (): void => {
  const tabmail = mainWin().gTabmail;
  const addons = tabmail.tabInfo.find((tab: any) => tab.browser?.currentURI?.spec === "about:addons");
  if (addons) tabmail.closeTab(addons);
};

/** The message shown in a message window. */
export const messageIn = (win: any): any =>
  win.gMessage ?? win.document.getElementById("messageBrowser")?.contentWindow?.gMessage;

/** The message a step opened: selected in the folder, in a tab or in a window (by subject, else null). */
export const openMessages = (): {
  readonly selectedInFolder: string | null;
  readonly messageTab: string | null;
  readonly messageWindow: string | null;
} => {
  const tabmail = mainWin().gTabmail;
  const tab = tabmail.currentTabInfo;
  const [win] = [...Services.wm.getEnumerator("mail:messageWindow")];
  return {
    selectedInFolder:
      tab.mode.name === "mail3PaneTab"
        ? subjectOf(tabmail.currentAbout3Pane?.gDBView?.hdrForFirstSelectedMessage)
        : null,
    messageTab: tab.mode.name === "mailMessageTab" ? subjectOf(tab.message) : null,
    messageWindow: win ? subjectOf(messageIn(win)) : null,
  };
};

/** Close the message windows and any tab but the folder tab, for the next step. */
export const closeMessages = (): void => {
  for (const win of Services.wm.getEnumerator("mail:messageWindow")) win.close();
  const tabmail = mainWin().gTabmail;
  const tab = tabmail.currentTabInfo;
  if (tab.mode.name !== "mail3PaneTab") tabmail.closeTab(tab);
};
