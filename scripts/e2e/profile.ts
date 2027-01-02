// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A throwaway Thunderbird profile for the end-to-end test: two local accounts
// ("Local Folders" with a subfolder, and "Work"), made-up mail in mbox files,
// and the prefs that keep Thunderbird quiet, offline-friendly and remote-controllable.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAY_MS = 86_400_000;

/** One made-up message: where it is, its headers, its MIME body, and its Thunderbird flags. */
interface TestMail {
  readonly file: string;
  readonly id: string;
  /** How many days before the test run it was sent, or a fixed date. */
  readonly sent: number | string;
  readonly from: string;
  readonly to: string;
  /** As in the header: may be an encoded word. */
  readonly subject: string;
  readonly body: string;
  readonly unread?: boolean;
  readonly flagged?: boolean;
}

const plain = (text: string): string => `Content-Type: text/plain; charset=UTF-8\n\n${text}\n`;

const INBOX = "Local Folders/Inbox";

export const MAIL: readonly TestMail[] = [
  {
    file: INBOX,
    id: "m1",
    sent: 15,
    from: "Anna Example <anna@example.invalid>",
    to: "Me <me@example.invalid>",
    subject: "Invoice March",
    body: plain(
      "Hi,\nplease find the invoice for March attached in the next mail. The total is 420 euros.\nKind regards, Anna",
    ),
  },
  {
    file: INBOX,
    id: "m2",
    sent: 14,
    from: "Bob Builder <bob@example.invalid>",
    to: "Me <me@example.invalid>",
    subject: "Signed contract",
    unread: true,
    body: [
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "Here is the signed contract for the hoverboard project.",
      "--b1",
      'Content-Type: application/pdf; name="contract.pdf"',
      'Content-Disposition: attachment; filename="contract.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      // A one-page PDF with a text layer: "Contract for the flywheel warranty".
      "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvRm9udCAvU3VidHlwZSAvVHlwZTEgL0Jhc2VGb250",
      "IC9IZWx2ZXRpY2EgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0xlbmd0aCA2NSA+PgpzdHJlYW0KQlQg",
      "L0YxIDEyIFRmIDcyIDcyMCBUZCAoQ29udHJhY3QgZm9yIHRoZSBmbHl3aGVlbCB3YXJyYW50eSkg",
      "VGogRVQKZW5kc3RyZWFtCmVuZG9iagozIDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgNCAw",
      "IFIgL01lZGlhQm94IFswIDAgNjEyIDc5Ml0gL0NvbnRlbnRzIDIgMCBSIC9SZXNvdXJjZXMgPDwg",
      "L0ZvbnQgPDwgL0YxIDEgMCBSID4+ID4+ID4+CmVuZG9iago0IDAgb2JqCjw8IC9UeXBlIC9QYWdl",
      "cyAvS2lkcyBbMyAwIFJdIC9Db3VudCAxID4+CmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9DYXRh",
      "bG9nIC9QYWdlcyA0IDAgUiA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAow",
      "MDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNzkgMDAwMDAgbiAKMDAwMDAwMDE5NCAwMDAwMCBu",
      "IAowMDAwMDAwMzIwIDAwMDAwIG4gCjAwMDAwMDAzNzcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6",
      "ZSA2IC9Sb290IDUgMCBSID4+CnN0YXJ0eHJlZgo0MjYKJSVFT0YK",
      "--b1--",
      "",
    ].join("\n"),
  },
  {
    file: INBOX,
    id: "m3",
    sent: 13,
    from: "Doc Brown <doc@example.invalid>",
    to: "Me <me@example.invalid>",
    subject: "Weekly report",
    flagged: true,
    body: "Content-Type: text/html; charset=UTF-8\n\n<html><body><p>The <b>weekly report</b> is ready. Flux capacitor numbers look great.</p></body></html>\n",
  },
  {
    file: INBOX,
    id: "m4",
    sent: 12,
    from: "Jürgen Müller <juergen@example.invalid>",
    to: "Me <me@example.invalid>",
    subject: "=?UTF-8?Q?Gr=C3=BC=C3=9Fe_aus_M=C3=BCnchen?=",
    body: plain("Grüße aus München! Das Treffen ist am Donnerstag."),
  },
  {
    file: "Local Folders/Archive.sbd/Old",
    id: "m5",
    sent: "Fri, 01 Mar 2019 08:00:00 +0100",
    from: "Travel Desk <travel@example.invalid>",
    to: "Me <me@example.invalid>",
    subject: "Travel booking 2019",
    body: plain("Old travel booking for the conference in 2019."),
  },
  {
    file: "Work/Inbox",
    id: "m6",
    sent: 8,
    from: "Release Team <release@example.invalid>",
    to: "Team <team@example.invalid>",
    subject: "Release notes 2.0",
    unread: true,
    body: plain("Release notes for version 2.0 of the project. Lunch is on the team."),
  },
];

/** The date a message was sent, `now` being the time of the test run. */
export const sentAt = (sent: number | string, now: number): Date =>
  typeof sent === "number" ? new Date(now - sent * DAY_MS) : new Date(sent);

// Thunderbird's X-Mozilla-Status flags.
const READ_FLAG = 0x1;
const MARKED_FLAG = 0x4;
const STATUS_DIGITS = 4;
const HEX = 16;

const mboxEntry = (mail: TestMail, now: number): string => {
  const status = (mail.unread ? 0 : READ_FLAG) | (mail.flagged ? MARKED_FLAG : 0);
  return [
    "From - Mon Jan  1 00:00:00 2026",
    `X-Mozilla-Status: ${status.toString(HEX).padStart(STATUS_DIGITS, "0")}`,
    "X-Mozilla-Status2: 00000000",
    `Message-ID: <${mail.id}@example.invalid>`,
    `Date: ${sentAt(mail.sent, now).toUTCString()}`,
    `From: ${mail.from}`,
    `To: ${mail.to}`,
    `Subject: ${mail.subject}`,
    "MIME-Version: 1.0",
    mail.body,
  ].join("\n");
};

const PREFS: Readonly<Record<string, string | number | boolean>> = {
  // Two local accounts; Thunderbird creates their Trash and Outbox itself.
  "mail.accountmanager.accounts": "account1,account2",
  "mail.accountmanager.localfoldersserver": "server1",
  "mail.account.account1.server": "server1",
  "mail.server.server1.type": "none",
  "mail.server.server1.hostname": "Local Folders",
  "mail.server.server1.name": "Local Folders",
  "mail.server.server1.userName": "nobody",
  "mail.server.server1.directory-rel": "[ProfD]Mail/Local Folders",
  "mail.account.account2.server": "server2",
  "mail.server.server2.type": "none",
  "mail.server.server2.hostname": "Work",
  "mail.server.server2.name": "Work",
  "mail.server.server2.userName": "work",
  "mail.server.server2.directory-rel": "[ProfD]Mail/Work",
  // The add-on is unsigned; let it in from the profile too.
  "xpinstall.signatures.required": false,
  "extensions.autoDisableScopes": 0,
  "extensions.enabledScopes": 15,
  "extensions.update.enabled": false,
  "extensions.getAddons.cache.enabled": false,
  // Console output on stdout, for the log.
  "devtools.console.stdout.chrome": true,
  "devtools.console.stdout.content": true,
  "browser.dom.window.dump.enabled": true,
  // No first-run dialogs, start pages, updates or telemetry.
  "mail.shell.checkDefaultClient": false,
  "mailnews.start_page.enabled": false,
  "mail.rights.version": 1,
  "mail.provider.suppress_dialog_on_startup": true,
  "mail.inappnotifications.enabled": false,
  "app.donation.eoy.version.viewed": 999,
  "app.update.disabledForTesting": true,
  "app.update.auto": false,
  "datareporting.policy.dataSubmissionPolicyBypassNotification": true,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.reportingpolicy.firstRun": false,
  "network.dns.disablePrefetch": true,
  "mailnews.auto_config_url": "",
};

const prefLine = ([name, value]: readonly [string, string | number | boolean]): string =>
  `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`;

/** Write a fresh profile to `dir`; Marionette listens on `port`. */
export const makeProfile = (dir: string, port: number, now: number): void => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "Mail", "Local Folders", "Archive.sbd"), { recursive: true });
  mkdirSync(join(dir, "Mail", "Work"), { recursive: true });
  const prefs = { ...PREFS, "marionette.port": port };
  writeFileSync(join(dir, "user.js"), Object.entries(prefs).map(prefLine).join("\n") + "\n");
  writeFileSync(join(dir, "Mail", "Local Folders", "Archive"), "");
  const files = Map.groupBy(MAIL, (mail) => mail.file);
  for (const [file, mails] of files) {
    writeFileSync(join(dir, "Mail", file), mails.map((mail) => mboxEntry(mail, now)).join("\n") + "\n");
  }
};

/** Add a pref to an existing profile's user.js. */
export const addPref = (dir: string, name: string, value: string | number | boolean): void => {
  writeFileSync(join(dir, "user.js"), prefLine([name, value]) + "\n", { flag: "a" });
};
