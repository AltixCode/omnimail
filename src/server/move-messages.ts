import prisma from "@/lib/db";
import { folderRole, pickFolder, ROLE_USE, type FolderRole, type RoleFolder } from "@/lib/folder-roles";
import eventBus from "./event-bus";
import { imapWorkerPool } from "./imap-worker";
import { nextPlaceholderUid } from "./sent-copy";

const NEW_FOLDER_NAMES: Record<FolderRole, string> = {
  inbox: "INBOX",
  sent: "Sent",
  drafts: "Drafts",
  trash: "Trash",
  spam: "Spam",
  archive: "Archive",
};

/** The account's folder for a role. A missing one is created here and, on first use, on the server. */
export async function resolveRoleFolder(accountId: string, role: FolderRole) {
  const found = pickFolder(role, await prisma.folder.findMany({ where: { accountId } }));
  if (found) return found;
  const path = NEW_FOLDER_NAMES[role];
  return prisma.folder.upsert({
    where: { accountId_path: { accountId, path } },
    update: { specialUse: ROLE_USE[role] },
    create: { accountId, name: path, path, specialUse: ROLE_USE[role] },
  });
}

export interface MovableMessage {
  id: string;
  uid: number;
  accountId: string;
  folderId: string;
  folder: { path: string };
}

/** Name of the queued action, as shown in the activity log. */
function actionFor(target: RoleFolder): string {
  const role = folderRole(target);
  return role && ["trash", "archive", "inbox", "spam"].includes(role) ? role : "move";
}

/**
 * Moves messages within their account: at once in the database, then on the
 * mail server. A moved row carries a placeholder UID until the server has said
 * which UID the message got; the queue passes that on to later actions.
 */
export async function moveMessages<T extends MovableMessage>(
  messages: T[],
  target: RoleFolder & { id: string; accountId: string },
): Promise<T[]> {
  const moving = messages.filter((m) => m.accountId === target.accountId && m.folderId !== target.id);
  if (moving.length === 0) return [];
  const placed = moving.map((m) => ({ ...m, placeholder: nextPlaceholderUid() }));
  await prisma.$transaction(
    placed.map((m) => prisma.message.update({ where: { id: m.id }, data: { folderId: target.id, uid: m.placeholder } })),
  );
  for (const m of moving) eventBus.broadcast("message-updated", { id: m.id, folderId: target.id });

  for (const [folderPath, group] of Map.groupBy(placed, (m) => m.folder.path)) {
    await imapWorkerPool.queueAction({
      accountId: target.accountId,
      action: actionFor(target),
      folderPath,
      targetPath: target.path,
      uids: group.map((m) => m.uid),
      targetUids: group.map((m) => m.placeholder),
    });
  }
  return moving;
}

/** Queues one flag change or deletion, grouped by folder. */
export async function queueForMessages(messages: MovableMessage[], action: string) {
  const byFolder = Map.groupBy(messages, (m) => m.folderId);
  for (const group of byFolder.values()) {
    const { accountId, folder } = group[0]!;
    await imapWorkerPool.queueAction({ accountId, action, folderPath: folder.path, uids: group.map((m) => m.uid) });
  }
}

export async function refreshFolderCounts(folderIds: Iterable<string>) {
  await Promise.all(
    [...new Set(folderIds)].map(async (folderId) => {
      const [unreadCount, totalCount] = await Promise.all([
        prisma.message.count({ where: { folderId, isRead: false } }),
        prisma.message.count({ where: { folderId } }),
      ]);
      await prisma.folder.updateMany({ where: { id: folderId }, data: { unreadCount, totalCount } });
      eventBus.broadcast("folder-updated", { folderId, unreadCount, totalCount });
    }),
  );
}

/** Removes messages here and on the server. There is no way back. */
export async function deleteForGood(messages: MovableMessage[]) {
  if (messages.length === 0) return;
  await prisma.message.deleteMany({ where: { id: { in: messages.map((m) => m.id) } } });
  for (const m of messages) eventBus.broadcast("message-deleted", { id: m.id, folderId: m.folderId });
  await queueForMessages(messages, "delete");
}

/** The matching folder of another account, for a move that spans accounts. */
export async function sameFolderIn(accountId: string, folder: RoleFolder) {
  const folders = await prisma.folder.findMany({ where: { accountId } });
  const role = folderRole(folder);
  return (role && pickFolder(role, folders)) || folders.find((f) => f.path === folder.path) || folders.find((f) => f.name === folder.name) || null;
}

const senderOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

/** "Not spam" trusts the sender's images; "Spam" withdraws that trust. */
export async function learnSenders(
  userId: string,
  moved: (MovableMessage & { fromAddress: string; folder: RoleFolder })[],
  target: RoleFolder,
) {
  const role = folderRole(target);
  if (role === "spam") {
    await prisma.trustedSender.deleteMany({ where: { userId, email: { in: moved.map((m) => senderOf(m.fromAddress)) } } });
  } else if (role === "inbox") {
    const senders = new Set(moved.filter((m) => folderRole(m.folder) === "spam").map((m) => senderOf(m.fromAddress)));
    await prisma.trustedSender.createMany({
      data: [...senders].filter((email) => email.includes("@")).map((email) => ({ userId, email })),
      skipDuplicates: true,
    });
  }
}
