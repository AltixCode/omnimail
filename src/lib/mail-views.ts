import type { Prisma } from "@prisma/client";
import { ROLE_NAMES, ROLE_USE, type FolderRole } from "./folder-roles";

/** The same folders as folderRole() finds, as a database filter. */
const inRole = (role: FolderRole): Prisma.MessageWhereInput => ({
  folder: {
    OR: [
      { specialUse: ROLE_USE[role] },
      ...(role === "archive" ? [{ specialUse: "\\All", OR: [{ path: { startsWith: "[Gmail]" } }, { path: { startsWith: "[Google Mail]" } }] }] : []),
      {
        specialUse: null,
        OR: [
          { name: { in: ROLE_NAMES[role], mode: "insensitive" as const } },
          ...ROLE_NAMES[role].flatMap((name) =>
            ["/", "."].map((d) => ({ path: { endsWith: d + name, mode: "insensitive" as const } })),
          ),
        ],
      },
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
      return inRole("sent");
    case "trash":
      return inRole("trash");
    case "spam":
      return inRole("spam");
    case "archive":
      return inRole("archive");
    case "drafts":
    case "draft":
      return inRole("drafts");
    case "inbox":
      return {
        folder: { OR: [{ specialUse: "\\Inbox" }, { path: "INBOX" }, { name: "INBOX" }] },
        OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
      };
    default:
      return {};
  }
}
