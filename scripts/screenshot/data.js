// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Made-up mail for the README screenshot: no real people or addresses.

const MINUTE = 60_000;
const DAY = 86_400_000;

/** "Now" in the screenshot: the day Marty arrives in the future. */
export const NOW = new Date(2015, 9, 21, 16, 29).getTime();

/** What the screenshot shows typed in the search box. */
export const QUERY = "clock";

export const ACCOUNTS = [
  { id: "home", name: "Hill Valley" },
  { id: "uac", name: "UAC Mars" },
  { id: "y2k", name: "Millennium IT" },
];

export const TAGS = [
  { key: "$label1", tag: "Important", color: "#e5484d" },
  { key: "$label4", tag: "To Do", color: "#30a46c" },
  { key: "flux", tag: "Time travel", color: "#8e4ec6" },
];

const tagNames = Object.fromEntries(TAGS.map(({ key, tag }) => [key, tag]));

let next = 1;
const mail = (accountId, folder, date, subject, author, recipients, text, extra = {}) => {
  const id = next++;
  const tags = extra.tags ?? [];
  return {
    record: {
      id,
      headerMessageId: `demo-${id}@example.invalid`,
      subject,
      author,
      recipients,
      date: typeof date === "number" ? date : date.getTime(),
      read: extra.read ?? true,
      flagged: extra.flagged ?? false,
      tags,
      tagNames: tags.map((key) => tagNames[key]),
      headersOnly: false,
      folderId: `${accountId}:${folder}`,
      accountId,
      account: ACCOUNTS.find((a) => a.id === accountId).name,
      folder,
    },
    text,
  };
};

export const MESSAGES = [
  mail(
    "home",
    "INBOX",
    NOW - 12 * MINUTE,
    "Your hoverboard order has shipped",
    "Mattel Future Toys <orders@example.invalid>",
    "Marty McFly <marty@example.invalid>",
    "Track your hoverboard. Note: does not work on water. Delivery before the clock strikes five.",
    { read: false },
  ),
  mail(
    "home",
    "INBOX/Time Machine",
    NOW - 47 * MINUTE,
    "Time circuits: set the destination clock to Oct 21, 2015",
    "Dr. Emmett Brown <doc@example.invalid>",
    "Marty McFly <marty@example.invalid>",
    "Marty, the time circuits are on. Destination time October 21, 2015, 4:29 PM. Roads? Where we're going we don't need roads.",
    { read: false, flagged: true, tags: ["flux", "$label1"] },
  ),
  mail(
    "home",
    "INBOX/Clock Tower",
    NOW - 1 * DAY - 3 * 60 * MINUTE,
    "Save the clock tower!",
    "Hill Valley Preservation Society <save@example.invalid>",
    "Marty McFly <marty@example.invalid>",
    "Thirty years ago lightning struck the clock tower and stopped it at 10:04 PM. Help us keep it exactly that way.",
    { tags: ["$label4"] },
  ),
  mail(
    "home",
    "Archive/1985",
    new Date(1985, 9, 26, 1, 21),
    "1.21 gigawatts?!",
    "Dr. Emmett Brown <doc@example.invalid>",
    "Marty McFly <marty@example.invalid>",
    "Great Scott! The only power source capable of generating 1.21 gigawatts is a bolt of lightning. Unfortunately you never know when or where it is going to strike. We know: Saturday, 10:04 PM, at the clock tower.",
    { tags: ["flux"] },
  ),
  mail(
    "home",
    "Archive/1955",
    new Date(1955, 10, 5, 6, 15),
    "Idea: a flux capacitor",
    "Dr. Emmett Brown <doc@example.invalid>",
    "Lab notebook <lab@example.invalid>",
    "Slipped while hanging a clock in the bathroom, hit my head on the sink, and when I came to I had a vision: the flux capacitor.",
  ),
  mail(
    "home",
    "INBOX",
    NOW - 2 * DAY,
    "Re: Why don't you make like a tree",
    "Biff Tannen <biff@example.invalid>",
    "Marty McFly <marty@example.invalid>",
    "...and get outta here. Your old man still owes me a report.",
  ),
  mail(
    "uac",
    "INBOX",
    new Date(1993, 11, 10, 9, 0),
    "Phobos base: teleporter test starts at 0900",
    "Union Aerospace Corp <hq@example.invalid>",
    "All marines <marines@example.invalid>",
    "Synchronize every clock on base with the teleporter. Do not touch the green barrels. Do not open the door to E1M8.",
    { tags: ["$label1"] },
  ),
  mail(
    "uac",
    "Incident Reports",
    new Date(1993, 11, 11, 3, 33),
    "Re: Something came through the gateway",
    "Night shift, Hangar E1M1 <hangar@example.invalid>",
    "UAC Security <security@example.invalid>",
    "Clocked out early. Imps everywhere. Found a shotgun and a blue key card. Requesting a BFG 9000 and backup.",
    { read: false, flagged: true },
  ),
  mail(
    "uac",
    "INBOX",
    new Date(1994, 0, 2, 12, 0),
    "Cheat sheet for the new hires",
    "IT Support <it@example.invalid>",
    "All marines <marines@example.invalid>",
    "IDDQD for the health insurance form, IDKFA for the armory. Please stop asking.",
  ),
  mail(
    "y2k",
    "Projects/Y2K",
    new Date(1999, 11, 31, 23, 58),
    "Two minutes to midnight: what happens to the clock?",
    "COBOL Team <cobol@example.invalid>",
    "Millennium Task Force <y2k@example.invalid>",
    "Every mainframe clock stores the year in two digits. At midnight 99 rolls over to 00, and the payroll thinks it is 1900 again. Coffee is in the break room.",
    { read: false, flagged: true, tags: ["$label1", "$label4"] },
  ),
  mail(
    "y2k",
    "Projects/Y2K",
    new Date(2000, 0, 1, 0, 1),
    "Re: Two minutes to midnight: what happens to the clock?",
    "Atomic Clock Desk <ops@example.invalid>",
    "Millennium Task Force <y2k@example.invalid>",
    "Lights are on, the elevators still work, the VCR is blinking 12:00 as always. Only the clock in the lobby shows January 1st, 1900.",
  ),
  mail(
    "y2k",
    "INBOX",
    new Date(1999, 5, 14, 10, 30),
    "Y2K readiness checklist (please sign by Friday)",
    "Millennium Task Force <y2k@example.invalid>",
    "All staff <staff@example.invalid>",
    "Check the BIOS clock, check the date fields, stock up on canned food and floppy disks.",
    { tags: ["$label4"] },
  ),
];

/** Indexing state shown in the footer. */
export const STATUS = { state: "ready", messages: 23_517, text: { state: "ready", done: 23_517, total: 23_517 } };
