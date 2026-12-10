import prisma from "@/lib/db";
import eventBus from "./event-bus";
import { imapWorkerPool } from "./imap-worker";

/** Returns due snoozed mail to the inbox, unread, so it gets noticed again. */
export async function wakeSnoozedMessages(now: Date = new Date()): Promise<number> {
  const due = await prisma.message.findMany({
    where: { snoozedUntil: { lte: now } },
    select: { id: true, uid: true, accountId: true, folderId: true, isStarred: true, folder: { select: { path: true } } },
    take: 200,
  });
  if (due.length === 0) return 0;

  await prisma.message.updateMany({
    where: { id: { in: due.map((m) => m.id) } },
    data: { snoozedUntil: null, isRead: false },
  });

  for (const [folderId, messages] of Map.groupBy(due, (m) => m.folderId)) {
    const unreadCount = await prisma.message.count({ where: { folderId, isRead: false } });
    await prisma.folder.update({ where: { id: folderId }, data: { unreadCount } });
    for (const m of messages) {
      eventBus.broadcast("message-updated", { id: m.id, folderId, isRead: false, isStarred: m.isStarred });
    }
    eventBus.broadcast("folder-updated", { folderId, unreadCount });
    // Mirror "unread" to the server, or the next sync marks it read again.
    const first = messages[0]!;
    await imapWorkerPool
      .queueAction({
        accountId: first.accountId,
        action: "mark-unread",
        folderPath: first.folder.path,
        targetPath: null,
        uids: messages.map((m) => m.uid),
      })
      .catch((err) => console.warn("Queue action error:", err));
  }
  return due.length;
}
