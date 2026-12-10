import type { Prisma } from "@prisma/client";

const named = (specialUse: string, ...words: string[]): Prisma.MessageWhereInput => ({
  folder: {
    OR: [
      { specialUse },
      ...words.flatMap((word) => [
        { name: { contains: word, mode: "insensitive" as const } },
        { path: { contains: word, mode: "insensitive" as const } },
      ]),
    ],
  },
});

/** Which messages a virtual folder ("inbox", "trash", "snoozed", …) contains. */
export function viewFilter(view: string, now: Date = new Date()): Prisma.MessageWhereInput {
  switch (view) {
    case "starred":
      return { isStarred: true };
    case "snoozed":
      return { snoozedUntil: { gt: now } };
    case "sent":
      return named("\\Sent", "Sent");
    case "trash":
      return named("\\Trash", "Trash");
    case "spam":
      return named("\\Junk", "Spam", "Junk");
    case "archive":
      return named("\\Archive", "Archive");
    case "drafts":
    case "draft":
      return named("\\Drafts", "Draft");
    case "inbox":
      return {
        folder: { OR: [{ specialUse: "\\Inbox" }, { path: "INBOX" }, { name: "INBOX" }] },
        OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
      };
    default:
      return {};
  }
}
