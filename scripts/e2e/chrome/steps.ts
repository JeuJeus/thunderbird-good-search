// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The end-to-end test's steps, one function each, run inside Thunderbird in
// chrome scope (see ../marionette.ts) by ../chrome.ts: it sends a step's
// source with every helper of helpers.ts. So a step may use only helpers, its
// parameters and Thunderbird's globals (globals.d.ts): nothing else of Node or
// this file. What it returns comes back as JSON.

import {
  ADDON_ID,
  KEYSET,
  addonErrors,
  addonLog,
  closeAddonsManager,
  closeMessages,
  findBrowser,
  key,
  mainWin,
  openMessages,
  openPopup,
  popupBrowser,
  popupDoc,
  pressShortcut,
  search,
  sleep,
  text,
  typeText,
  until,
  type Modifiers,
  type Searched,
} from "./helpers.ts";

/** Parse every mbox of every account (no add-on yet), so the add-on finds their messages: how many, and the Thunderbird version. */
export const prepare = async (): Promise<{ readonly total: number; readonly version: string }> => {
  const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
  const folders = [...MailServices.accounts.accounts].flatMap((account: any) => [
    ...account.incomingServer.rootFolder.descendants,
  ]);
  for (let round = 0; round < 6; round++) {
    for (const folder of folders) {
      try {
        folder.updateFolder(null);
      } catch {
        // A folder that cannot update yet is tried again next round.
      }
    }
    await sleep(2000);
  }
  let total = 0;
  for (const folder of folders) {
    try {
      total += Number(folder.msgDatabase.dBFolderInfo.numMessages);
    } catch {
      // A folder without a database holds no test mail.
    }
  }
  return { total, version: Services.appinfo.version };
};

export interface Installed {
  readonly error?: unknown;
  readonly version?: string;
  readonly active?: boolean;
  readonly shortcut?: boolean;
  readonly button?: boolean;
}

/** Install the add-on from `xpi` like Add-ons Manager → Install Add-on From File. */
export const install = async (xpi: string): Promise<Installed> => {
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  await sleep(2000);
  const installer = await AddonManager.getInstallForFile(new FileUtils.File(xpi));
  if (installer.error) return { error: installer.error };
  const addon = await installer.install();
  await until(() => WebExtensionPolicy.getByID(ADDON_ID)?.active, 20000);
  await until(() => mainWin().document.getElementById(KEYSET), 10000);
  return {
    version: addon.version,
    active: addon.isActive && !addon.appDisabled,
    shortcut: Boolean(mainWin().document.getElementById(KEYSET)),
    button: Boolean(mainWin().document.querySelector(`[extension='${ADDON_ID}']`)),
  };
};

/** After a restart: the add-on is back, with its shortcut. */
export const started = async (): Promise<{ readonly active: boolean; readonly shortcut: boolean }> => {
  await until(() => WebExtensionPolicy.getByID(ADDON_ID)?.active, 30000);
  await until(() => mainWin().document.getElementById(KEYSET), 20000);
  return {
    active: Boolean(WebExtensionPolicy.getByID(ADDON_ID)?.active),
    shortcut: Boolean(mainWin().document.getElementById(KEYSET)),
  };
};

export interface Opened {
  readonly opened: boolean;
  readonly status?: string;
}

/** Open the popup with Alt+Shift+Space and wait until indexing and text reading are done. */
export const openAndWait = async (): Promise<Opened> => {
  if (!(await openPopup())) return { opened: false };
  const status = await until(() => {
    const line = text(popupDoc()?.getElementById("status"));
    return line && !/Index|Read|Load/i.test(line) && line;
  }, 60000);
  return status ? { opened: true, status } : { opened: true };
};

/** Search for `query` in the open popup. */
export const searchFor = (query: string): Promise<Searched> => search(query);

/** Type a key and part of a value: the suggestions shown. */
export const suggest = async (typed: string): Promise<readonly string[]> => {
  const doc = popupDoc();
  const input = doc.getElementById("query");
  input.value = typed;
  input.setSelectionRange(typed.length, typed.length);
  input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  await sleep(900);
  return [...doc.querySelectorAll("#suggestions > li")].map(text);
};

export interface Previewed {
  readonly shown: boolean;
  readonly text: string;
  readonly hiddenAfter: boolean;
}

/** Search `query`, hold Ctrl: the preview's text; then release it. */
export const preview = async (query: string): Promise<Previewed> => {
  await search(query);
  const win = popupDoc().defaultView;
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(win);
  const ctrl = (): any => new win.KeyboardEvent("", { key: "Control", code: "ControlLeft", keyCode: 17 });
  tip.keydown(ctrl());
  await sleep(1200);
  const shown = !popupDoc().getElementById("preview").hidden;
  const previewText = text(popupDoc().getElementById("preview-text"));
  tip.keyup(ctrl());
  await sleep(500);
  return { shown, text: previewText, hiddenAfter: popupDoc().getElementById("preview").hidden };
};

export interface Shown {
  readonly opened?: false;
  readonly closed: boolean;
  readonly selectedInFolder: string | null;
  readonly messageTab: string | null;
  readonly messageWindow: string | null;
}

/**
 * Open the popup, type `typed`, then press `pressed` ("shortcut" for the
 * add-on's shortcut) with `mods`: what is open afterwards. Messages opened in
 * a tab or window are closed again, for the next step.
 */
export const keys = async (typed: string, pressed: string, mods: Modifiers): Promise<Shown> => {
  if (!(await openPopup())) {
    return { opened: false, closed: false, selectedInFolder: null, messageTab: null, messageWindow: null };
  }
  const popupWin = popupBrowser().ownerDocument.defaultView;
  popupWin.focus();
  await sleep(300);
  typeText(popupWin, typed);
  await sleep(1200);
  if (pressed === "shortcut") await pressShortcut();
  else key(popupWin, pressed, mods);
  const closed = await until(() => !popupBrowser(), 6000);
  await sleep(1500);
  const shown = { closed, ...openMessages() };
  closeMessages();
  await until(() => !popupBrowser(), 3000);
  await sleep(800);
  return shown;
};

/** The add-on's settings page in the Add-ons Manager: whether it loads. */
export const settings = async (): Promise<{ readonly loaded: boolean }> => {
  mainWin().openAddonsMgr(`addons://detail/${encodeURIComponent(ADDON_ID)}/preferences`);
  const browser = await until(() => findBrowser("/options/options.html"), 15000);
  await sleep(3000);
  closeAddonsManager();
  return { loaded: Boolean(browser) };
};

export interface About {
  readonly opened: boolean;
  readonly links?: number;
}

/**
 * Click About in the popup's footer: the settings page opens. In this first session
 * (add-on in the main process) the settings page gets no messenger API, so whether it
 * scrolls to About and shows the version can't be seen here; the later session checks
 * that it loads without script errors.
 */
export const about = async (): Promise<About> => {
  if (!(await openPopup())) return { opened: false };
  const link = await until(() => popupDoc()?.getElementById("about"), 10000);
  if (!link) return { opened: false };
  link.click();
  const browser = await until(() => findBrowser("/options/options.html"), 15000);
  const links = browser?.contentDocument?.querySelectorAll("#links a").length ?? 0;
  closeAddonsManager();
  return { opened: Boolean(browser), links };
};

export interface Feedback {
  readonly opened: boolean;
  readonly to?: readonly string[];
  readonly subject?: string;
  readonly lines?: readonly string[];
  readonly errors?: readonly string[];
}

/**
 * Click Feedback in the popup's footer: a new message opens, filled in; it is closed
 * unsent. (Whether the popup then closes can't be seen in this first session, as with
 * the settings page.)
 */
export const feedback = async (): Promise<Feedback> => {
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
  const to = [...win.document.querySelectorAll("#toAddrContainer mail-address-pill")].map(
    (pill: any) => pill.emailAddress,
  );
  const subject = win.document.getElementById("msgSubject")?.value ?? "";
  const lines = String(win.document.getElementById("messageEditor")?.contentDocument?.body?.innerText ?? "").split(
    "\n",
  );
  win.gContentChanged = false;
  win.gMsgCompose.bodyModified = false;
  win.close();
  return { opened: true, to, subject, lines };
};

/** Script errors from the add-on's pages so far, and what it logged. */
export const diagnostics = async (): Promise<{
  readonly errors: readonly string[];
  readonly log: readonly string[];
}> => {
  await sleep(500);
  return { errors: addonErrors(), log: addonLog() };
};
