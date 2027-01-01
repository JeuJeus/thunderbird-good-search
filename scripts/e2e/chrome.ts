// SPDX-License-Identifier: AGPL-3.0-or-later
//
// JavaScript the end-to-end test runs inside Thunderbird, in chrome scope (see
// marionette.ts): helpers to find the popup, press keys and search, then one
// script body per step. Each is the body of an async function; its return
// value comes back as JSON.
//
// Keys are sent with nsITextInputProcessor, so they go through Thunderbird's
// own key handling, shortcuts included. Reading the popup's page needs the
// add-on to run in Thunderbird's main process (extensions.webextensions.remote
// false); steps that only press keys and look at windows work either way.

export const ADDON_ID = "good-search@jeujeus.de";

/** Prepended to every step. */
export const HELPERS = String.raw`
const ID = ${JSON.stringify(ADDON_ID)};
const KEYSET = "ext-keyset-id-" + ID.replace(/[@.]/g, "_");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value || Date.now() > end) return value;
    await sleep(200);
  }
};
const mainWin = () => Services.wm.getMostRecentWindow("mail:3pane");
const allBrowsers = function* () {
  for (const win of Services.wm.getEnumerator(null))
    for (const browser of win.document.querySelectorAll("browser")) {
      yield browser;
      for (const inner of browser.contentDocument?.querySelectorAll?.("browser") ?? []) yield inner;
    }
};
const findBrowser = (suffix) => {
  for (const browser of allBrowsers()) if (browser.currentURI?.spec.endsWith(suffix)) return browser;
  return null;
};
const popupBrowser = () => findBrowser("/popup/popup.html");
const popupDoc = () => popupBrowser()?.contentDocument ?? null;
const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const KEY_CODES = { " ": 32, Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, Tab: 9, Control: 17 };
const key = (win, name, mods = {}) => {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(win);
  const held = [["Alt", mods.alt], ["Shift", mods.shift], ["Control", mods.ctrl]].filter(([, on]) => on).map(([m]) => m);
  const codeOf = (k) => {
    if (k === " ") return "Space";
    if (["Alt", "Shift", "Control"].includes(k)) return k + "Left";
    return k.length === 1 ? "Key" + k.toUpperCase() : k;
  };
  const event = (k) => new win.KeyboardEvent("", {
    key: k,
    code: codeOf(k),
    keyCode: KEY_CODES[k] ?? (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0),
  });
  held.forEach((m) => tip.keydown(event(m)));
  tip.keydown(event(name));
  tip.keyup(event(name));
  held.reverse().forEach((m) => tip.keyup(event(m)));
};
const typeText = (win, value) => { for (const ch of value) key(win, ch); };
const pressShortcut = async () => {
  const win = mainWin();
  win.focus();
  await sleep(300);
  key(win, " ", { alt: true, shift: true });
};
const openPopup = async () => {
  for (let i = 0; i < 5 && !popupBrowser(); i++) {
    await pressShortcut();
    await until(popupBrowser, 3000);
  }
  await sleep(1500);
  return Boolean(popupBrowser());
};
const results = (doc) => [...doc.querySelectorAll("#results > li.result")].map((li) => ({
  subject: text(li.querySelector(".subject")),
  marked: [...li.querySelectorAll(".subject mark")].map(text).join(""),
  snippet: text(li.querySelector(".snippet")) || null,
}));
const search = async (query) => {
  const doc = popupDoc();
  const input = doc.getElementById("query");
  input.focus();
  input.value = query;
  input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  await sleep(900);
  return { status: text(doc.getElementById("status")), results: results(doc) };
};
const strip = (value) => String(value).replace(/moz-extension:\/\/[^/]+/g, "moz-extension://…");
const addonErrors = () => Services.console.getMessageArray()
  .filter((m) => m instanceof Ci.nsIScriptError && /^moz-extension:/.test(m.sourceName ?? ""))
  .map((m) => strip(m.errorMessage.slice(0, 300) + " @ " + m.sourceName + ":" + m.lineNumber));
const addonLog = () => Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage).getEvents()
  .filter((e) => /^moz-extension:/.test(e.filename ?? ""))
  .map((e) => strip(e.level + ": " + e.arguments.map((a) => (typeof a === "string" ? a : a?.message ?? String(a))).join(" ")));
const subjectOf = (header) => header?.mime2DecodedSubject ?? null;
`;

/** Parse every mbox of every account (no add-on yet), so the add-on finds their messages: how many, and the Thunderbird version. */
export const PREPARE = String.raw`
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const folders = [...MailServices.accounts.accounts].flatMap((account) => [...account.incomingServer.rootFolder.descendants]);
for (let round = 0; round < 6; round++) {
  for (const folder of folders) { try { folder.updateFolder(null); } catch {} }
  await sleep(2000);
}
let total = 0;
for (const folder of folders) { try { total += folder.msgDatabase.dBFolderInfo.numMessages; } catch {} }
return { total, version: Services.appinfo.version };
`;

/** Install the add-on like Add-ons Manager → Install Add-on From File; arguments[0] is the .xpi path. */
export const INSTALL = String.raw`
const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
await sleep(2000);
const install = await AddonManager.getInstallForFile(new FileUtils.File(arguments[0]));
if (install.error) return { error: install.error };
const addon = await install.install();
await until(() => WebExtensionPolicy.getByID(ID)?.active, 20000);
await until(() => mainWin().document.getElementById(KEYSET), 10000);
return {
  version: addon.version,
  active: addon.isActive && !addon.appDisabled,
  shortcut: Boolean(mainWin().document.getElementById(KEYSET)),
  button: Boolean(mainWin().document.querySelector("[extension='" + ID + "']")),
};
`;

/** After a restart: the add-on is back, with its shortcut. */
export const STARTED = String.raw`
await until(() => WebExtensionPolicy.getByID(ID)?.active, 30000);
await until(() => mainWin().document.getElementById(KEYSET), 20000);
return { active: Boolean(WebExtensionPolicy.getByID(ID)?.active), shortcut: Boolean(mainWin().document.getElementById(KEYSET)) };
`;

/** Open the popup with Alt+Shift+Space and wait until indexing and text reading are done. */
export const OPEN_AND_WAIT = String.raw`
if (!(await openPopup())) return { opened: false };
const status = await until(() => {
  const line = text(popupDoc()?.getElementById("status"));
  return line && !/Index|Read|Load/i.test(line) && line;
}, 60000);
return { opened: true, status };
`;

/** Search for arguments[0] in the open popup. */
export const SEARCH = "return search(arguments[0]);";

/** Type a key and part of a value: the suggestions shown. */
export const SUGGEST = String.raw`
const doc = popupDoc();
const input = doc.getElementById("query");
input.value = arguments[0];
input.setSelectionRange(input.value.length, input.value.length);
input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
await sleep(900);
return [...doc.querySelectorAll("#suggestions > li")].map(text);
`;

/** Search arguments[0], hold Ctrl: the preview's text; then release it. */
export const PREVIEW = String.raw`
await search(arguments[0]);
const win = popupDoc().defaultView;
const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
tip.beginInputTransactionForTests(win);
const ctrl = () => new win.KeyboardEvent("", { key: "Control", code: "ControlLeft", keyCode: 17 });
tip.keydown(ctrl());
await sleep(1200);
const shown = !popupDoc().getElementById("preview").hidden;
const previewText = text(popupDoc().getElementById("preview-text"));
tip.keyup(ctrl());
await sleep(500);
return { shown, text: previewText, hiddenAfter: popupDoc().getElementById("preview").hidden };
`;

/**
 * Open the popup, type arguments[0], then press arguments[1] with modifiers
 * arguments[2] (or nothing for ""): what is open afterwards. Messages opened in
 * a tab or window are closed again, for the next step.
 */
export const KEYS = String.raw`
if (!(await openPopup())) return { opened: false };
const popupWin = popupBrowser().ownerDocument.defaultView;
popupWin.focus();
await sleep(300);
typeText(popupWin, arguments[0]);
await sleep(1200);
if (arguments[1] === "shortcut") await pressShortcut();
else key(popupWin, arguments[1], arguments[2]);
const closed = Boolean(await until(() => !popupBrowser(), 6000));
await sleep(1500);
const tabmail = mainWin().gTabmail;
const tab = tabmail.currentTabInfo;
const windows = [...Services.wm.getEnumerator("mail:messageWindow")];
const shown = {
  closed,
  selectedInFolder: tab.mode.name === "mail3PaneTab" ? subjectOf(tabmail.currentAbout3Pane?.gDBView?.hdrForFirstSelectedMessage) : null,
  messageTab: tab.mode.name === "mailMessageTab" ? subjectOf(tab.message) : null,
  messageWindow: windows[0] ? subjectOf(windows[0].gMessage ?? windows[0].document.getElementById("messageBrowser")?.contentWindow?.gMessage) : null,
};
windows.forEach((win) => win.close());
if (tab.mode.name !== "mail3PaneTab") tabmail.closeTab(tab);
await until(() => !popupBrowser(), 3000);
await sleep(800);
return shown;
`;

/** The add-on's settings page in the Add-ons Manager: whether it loads. */
export const SETTINGS = String.raw`
mainWin().openAddonsMgr("addons://detail/" + encodeURIComponent(ID) + "/preferences");
const browser = await until(() => findBrowser("/options/options.html"), 15000);
await sleep(3000);
const tabmail = mainWin().gTabmail;
const addons = tabmail.tabInfo.find((tab) => tab.browser?.currentURI?.spec === "about:addons");
if (addons) tabmail.closeTab(addons);
return { loaded: Boolean(browser) };
`;

/**
 * Click About in the popup's footer: the settings page opens. In this first session
 * (add-on in the main process) the settings page gets no messenger API, so whether it
 * scrolls to About and shows the version can't be seen here; the later session checks
 * that it loads without script errors.
 */
export const ABOUT = String.raw`
if (!(await openPopup())) return { opened: false };
const link = await until(() => popupDoc()?.getElementById("about"), 10000);
if (!link) return { opened: false };
link.click();
const browser = await until(() => findBrowser("/options/options.html"), 15000);
const links = browser?.contentDocument?.querySelectorAll("#links a").length ?? 0;
const tabmail = mainWin().gTabmail;
const addons = tabmail.tabInfo.find((tab) => tab.browser?.currentURI?.spec === "about:addons");
if (addons) tabmail.closeTab(addons);
return { opened: Boolean(browser), links };
`;

/**
 * Click Feedback in the popup's footer: a new message opens, filled in; it is closed
 * unsent. (Whether the popup then closes can't be seen in this first session, as with
 * the settings page.)
 */
export const FEEDBACK = String.raw`
if (!(await openPopup())) return { opened: false };
const link = await until(() => popupDoc()?.getElementById("feedback"), 10000);
if (!link) return { opened: false };
link.click();
const win = await until(() => {
  const compose = Services.wm.getMostRecentWindow("msgcompose");
  return compose?.gMsgCompose && compose.document.readyState === "complete" && compose;
}, 15000);
if (!win) return { opened: false, errors: addonErrors() };
await sleep(1500);
const to = [...win.document.querySelectorAll("#toAddrContainer mail-address-pill")].map((pill) => pill.emailAddress);
const subject = win.document.getElementById("msgSubject")?.value ?? "";
const lines = (win.document.getElementById("messageEditor")?.contentDocument?.body?.innerText ?? "").split("\n");
win.gContentChanged = false;
win.gMsgCompose.bodyModified = false;
win.close();
return { opened: true, to, subject, lines };
`;

/** Script errors from the add-on's pages so far, and what it logged. */
export const DIAGNOSTICS = "await sleep(500); return { errors: addonErrors(), log: addonLog() };";
