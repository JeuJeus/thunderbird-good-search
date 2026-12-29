// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Made-up mail for the README screenshot: no real people or addresses.

import type { MessageRecord } from "../../src/core/record.ts";
import type { Status } from "../../src/protocol.ts";
import type { MailAccount, MessageTag } from "../../src/thunderbird.ts";

/** Local time, so the screenshot shows the same times in every time zone. */
const localTime = (iso: string): number => new Date(iso).getTime();

/** "Now" in the screenshot: the day Marty arrives in the future. */
export const NOW = localTime("2015-10-21T16:29");

/** What the screenshot shows typed in the search box. */
export const QUERY = "clock";

export const ACCOUNTS: readonly MailAccount[] = [
  { id: "home", name: "Hill Valley" },
  { id: "uac", name: "UAC Mars" },
  { id: "y2k", name: "Millennium IT" },
];

export const TAGS: readonly MessageTag[] = [
  { key: "$label1", tag: "Important", color: "#e5484d" },
  { key: "$label4", tag: "To Do", color: "#30a46c" },
  { key: "flux", tag: "Time travel", color: "#8e4ec6" },
];

const tagNames: ReadonlyMap<string, string> = new Map(TAGS.map(({ key, tag }) => [key, tag]));

/** A made-up message: where it is, its headers (local `date`), its text and flags. */
interface DemoMail {
  readonly accountId: string;
  readonly folder: string;
  readonly date: string;
  readonly subject: string;
  readonly author: string;
  readonly recipients: string;
  readonly text: string;
  readonly read?: boolean;
  readonly flagged?: boolean;
  readonly tags?: readonly string[];
}

export interface DemoMessage {
  readonly record: MessageRecord;
  readonly text: string;
}

/** A message as the index stores it (core/record.ts), and its text. */
const toMessage = (
  { accountId, folder, date, subject, author, recipients, text, ...flags }: DemoMail,
  index: number,
): DemoMessage => {
  const id = index + 1;
  const tags = flags.tags ?? [];
  return {
    record: {
      id,
      headerMessageId: `demo-${id}@example.invalid`,
      subject,
      author,
      recipients,
      date: localTime(date),
      read: flags.read ?? true,
      flagged: flags.flagged ?? false,
      tags,
      tagNames: tags.map((key) => tagNames.get(key) ?? key),
      headersOnly: false,
      folderId: `${accountId}:${folder}`,
      accountId,
      account: ACCOUNTS.find((account) => account.id === accountId)?.name ?? "",
      folder,
    },
    text,
  };
};

const MAIL: readonly DemoMail[] = [
  {
    accountId: "home",
    folder: "INBOX",
    date: "2015-10-21T16:17",
    subject: "Your hoverboard order has shipped",
    author: "Hover Toys Unlimited <orders@example.invalid>",
    recipients: "Marty McFly <marty@example.invalid>",
    text: "Track your hoverboard. Note: does not work on water. Delivery before the clock strikes five.",
    read: false,
  },
  {
    accountId: "home",
    folder: "INBOX/Time Machine",
    date: "2015-10-21T15:42",
    subject: "Time circuits: set the destination clock to Oct 21, 2015",
    author: "Dr. Emmett Brown <doc@example.invalid>",
    recipients: "Marty McFly <marty@example.invalid>",
    text: "Marty, the time circuits are on. Destination time October 21, 2015, 4:29 PM. Roads? Where we're going we don't need roads.",
    read: false,
    flagged: true,
    tags: ["flux", "$label1"],
  },
  {
    accountId: "home",
    folder: "INBOX/Clock Tower",
    date: "2015-10-20T13:29",
    subject: "Save the clock tower!",
    author: "Hill Valley Preservation Society <save@example.invalid>",
    recipients: "Marty McFly <marty@example.invalid>",
    text: "Thirty years ago lightning struck the clock tower and stopped it at 10:04 PM. Help us keep it exactly that way.",
    tags: ["$label4"],
  },
  {
    accountId: "home",
    folder: "Archive/1985",
    date: "1985-10-26T01:21",
    subject: "1.21 gigawatts?!",
    author: "Dr. Emmett Brown <doc@example.invalid>",
    recipients: "Marty McFly <marty@example.invalid>",
    text: "Great Scott! The only power source capable of generating 1.21 gigawatts is a bolt of lightning. Unfortunately you never know when or where it is going to strike. We know: Saturday, 10:04 PM, at the clock tower.",
    tags: ["flux"],
  },
  {
    accountId: "home",
    folder: "Archive/1955",
    date: "1955-11-05T06:15",
    subject: "Idea: a flux capacitor",
    author: "Dr. Emmett Brown <doc@example.invalid>",
    recipients: "Lab notebook <lab@example.invalid>",
    text: "Slipped while hanging a clock in the bathroom, hit my head on the sink, and when I came to I had a vision: the flux capacitor.",
  },
  {
    accountId: "home",
    folder: "INBOX",
    date: "2015-10-19T16:29",
    subject: "Re: Why don't you make like a tree",
    author: "Biff Tannen <biff@example.invalid>",
    recipients: "Marty McFly <marty@example.invalid>",
    text: "...and get outta here. Your old man still owes me a report.",
  },
  {
    accountId: "uac",
    folder: "INBOX",
    date: "1993-12-10T09:00",
    subject: "Phobos base: teleporter test starts at 0900",
    author: "Union Aerospace Corp <hq@example.invalid>",
    recipients: "All marines <marines@example.invalid>",
    text: "Synchronize every clock on base with the teleporter. Do not touch the green barrels. Do not open the door to E1M8.",
    tags: ["$label1"],
  },
  {
    accountId: "uac",
    folder: "Incident Reports",
    date: "1993-12-11T03:33",
    subject: "Re: Something came through the gateway",
    author: "Night shift, Hangar E1M1 <hangar@example.invalid>",
    recipients: "UAC Security <security@example.invalid>",
    text: "Clocked out early. Imps everywhere. Found a shotgun and a blue key card. Requesting a BFG 9000 and backup.",
    read: false,
    flagged: true,
  },
  {
    accountId: "uac",
    folder: "INBOX",
    date: "1993-12-12T08:00",
    subject: "Rip and tear: please clock in first",
    author: "UAC Payroll <payroll@example.invalid>",
    recipients: "All marines <marines@example.invalid>",
    text: "Marines who rip and tear without clocking in will not be paid overtime. Demons count only with a signed form 666.",
    read: false,
    tags: ["$label4"],
  },
  {
    accountId: "uac",
    folder: "INBOX",
    date: "1994-01-02T12:00",
    subject: "Cheat sheet for the new hires",
    author: "IT Support <it@example.invalid>",
    recipients: "All marines <marines@example.invalid>",
    text: "IDDQD for the health insurance form, IDKFA for the armory. Please stop asking.",
  },
  {
    accountId: "y2k",
    folder: "Projects/Y2K",
    date: "1999-12-31T23:58",
    subject: "Two minutes to midnight: what happens to the clock?",
    author: "COBOL Team <cobol@example.invalid>",
    recipients: "Millennium Task Force <y2k@example.invalid>",
    text: "Every mainframe clock stores the year in two digits. At midnight 99 rolls over to 00, and the payroll thinks it is 1900 again. Coffee is in the break room.",
    read: false,
    flagged: true,
    tags: ["$label1", "$label4"],
  },
  {
    accountId: "y2k",
    folder: "Projects/Y2K",
    date: "2000-01-01T00:01",
    subject: "Re: Two minutes to midnight: what happens to the clock?",
    author: "Atomic Clock Desk <ops@example.invalid>",
    recipients: "Millennium Task Force <y2k@example.invalid>",
    text: "Lights are on, the elevators still work, the VCR is blinking 12:00 as always. Only the clock in the lobby shows January 1st, 1900.",
  },
];

export const MESSAGES = MAIL.map(toMessage);

/** Indexing state shown in the footer. */
export const STATUS: Status = {
  state: "ready",
  messages: 23_517,
  foldersDone: 3,
  foldersTotal: 3,
  text: { state: "ready", done: 23_517, total: 23_517 },
};
