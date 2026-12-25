import type { MailAccount } from "@prisma/client";
import type { ImapFlow } from "imapflow";
import prisma from "@/lib/db";
import { BadRequestError, NotFoundError } from "@/lib/bad-request";
import { folderRole } from "@/lib/folder-roles";
import { isOfflineDemoHost } from "@/lib/offline-demo-host";
import eventBus from "./event-bus";
import { createImapClient } from "./imap-client";
import { imapWorkerPool } from "./imap-worker";
import { moveMessages, refreshFolderCounts, resolveRoleFolder } from "./move-messages";

/** Folders that vanished from the server go here too, unless they hold mail the server never had. */
export async function dropGoneFolders(accountId: string, onServer: Set<string>) {
  if (onServer.size === 0) return;
  const gone = await prisma.folder.findMany({
    where: {
      accountId,
      path: { notIn: [...onServer] },
      messages: { none: { uid: { lte: 0 } } },
    },
  });
  // Roles are kept: OmniMail makes an Archive or Trash itself and creates it on the server with the first move.
  const ids = gone.filter((f) => folderRole(f) === null).map((f) => f.id);
  if (ids.length === 0) return;
  await prisma.folder.deleteMany({ where: { id: { in: ids } } });
  eventBus.broadcast("folder-updated", { accountId });
}

/** A new UIDVALIDITY means every UID we know in this mailbox now names another message, or none. */
export async function forgetRebuiltMailbox(accountId: string, folderId: string, path: string, uidValidity: bigint) {
  const folder = await prisma.folder.findUnique({ where: { id: folderId }, select: { uidValidity: true } });
  if (!folder || folder.uidValidity === uidValidity) return;
  if (folder.uidValidity !== null) {
    await prisma.message.deleteMany({ where: { folderId, uid: { gt: 0 } } });
    await prisma.tombstone.deleteMany({ where: { accountId, folderPath: path } });
  }
  await prisma.folder.update({ where: { id: folderId }, data: { uidValidity } });
}

function cleanName(input: unknown): string {
  const name = typeof input === "string" ? input.trim() : "";
  if (!name) throw new BadRequestError("Give the folder a name");
  if (name.length > 100) throw new BadRequestError("The folder name is too long (100 characters at most)");
  if (/[/\\.%*"\p{Cc}]/u.test(name)) throw new BadRequestError('A folder name cannot contain / \\ . % * or "');
  return name;
}

/** Runs on the account's server, or not at all for a demo account, which has none. */
async function onServer<T>(account: MailAccount, work: (client: ImapFlow) => Promise<T>): Promise<T | null> {
  if (isOfflineDemoHost(account.imapHost)) return null;
  await imapWorkerPool.processActionQueue(account.id); // queued moves still use the old names
  const client = createImapClient(account, { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 });
  try {
    await client.connect();
  } catch {
    throw new BadRequestError("The mail server cannot be reached right now. Nothing was changed.");
  }
  try {
    return await work(client);
  } catch (err) {
    if (err instanceof BadRequestError) throw err;
    const said = (err as { responseText?: string }).responseText;
    throw new BadRequestError(said ? `The mail server refused: ${said}` : "The mail server refused the change.");
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function ownFolder(userId: string, id: string) {
  const folder = await prisma.folder.findFirst({ where: { id, account: { userId } }, include: { account: true } });
  if (!folder) throw new NotFoundError("Folder not found");
  if (folderRole(folder) || folder.specialUse) throw new BadRequestError("This folder belongs to the mailbox and cannot be changed");
  const siblings = await prisma.folder.findMany({ where: { accountId: folder.accountId } });
  return { folder, siblings, delimiter: delimiterOf(siblings) };
}

/** Servers use "/" or "."; a nested path shows which. */
const delimiterOf = (folders: { path: string }[]) =>
  folders.some((f) => f.path.includes("/")) || !folders.some((f) => /^INBOX\../i.test(f.path)) ? "/" : ".";

async function serverDelimiter(client: ImapFlow, fallback: string) {
  return (await client.list()).find((m) => m.delimiter)?.delimiter ?? fallback;
}

export async function createFolder(userId: string, input: { accountId?: unknown; name?: unknown; parentId?: unknown }) {
  const account = await prisma.mailAccount.findFirst({ where: { id: String(input.accountId ?? ""), userId } });
  if (!account) throw new NotFoundError("Account not found");
  const name = cleanName(input.name);
  const parent = input.parentId ? await prisma.folder.findFirst({ where: { id: String(input.parentId), accountId: account.id } }) : null;
  if (input.parentId && !parent) throw new NotFoundError("Parent folder not found");

  const folders = await prisma.folder.findMany({ where: { accountId: account.id } });
  const pathWith = (delimiter: string) => (parent ? `${parent.path}${delimiter}${name}` : name);
  const refuseTaken = (path: string) => {
    if (folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) throw new BadRequestError("A folder with this name exists already");
  };
  refuseTaken(pathWith(delimiterOf(folders)));
  const path =
    (await onServer(account, async (client) => {
      const wanted = pathWith(await serverDelimiter(client, delimiterOf(folders)));
      refuseTaken(wanted);
      const made = await client.mailboxCreate(wanted);
      return made.path; // may carry the server's own prefix, e.g. INBOX.
    })) ?? pathWith(delimiterOf(folders));
  const folder = await prisma.folder.upsert({
    where: { accountId_path: { accountId: account.id, path } },
    update: { name },
    create: { accountId: account.id, name, path },
  });
  eventBus.broadcast("folder-updated", { accountId: account.id });
  return folder;
}

export async function renameFolder(userId: string, id: string, input: { name?: unknown }) {
  const { folder, siblings, delimiter } = await ownFolder(userId, id);
  const name = cleanName(input.name);
  const pathWith = (d: string) => (folder.path.includes(d) ? folder.path.slice(0, folder.path.lastIndexOf(d) + 1) + name : name);
  const refuseTaken = (path: string) => {
    if (siblings.some((f) => f.id !== id && f.path.toLowerCase() === path.toLowerCase())) throw new BadRequestError("A folder with this name exists already");
  };
  refuseTaken(pathWith(delimiter));
  const done = await onServer(folder.account, async (client) => {
    const d = await serverDelimiter(client, delimiter);
    refuseTaken(pathWith(d));
    return { path: (await client.mailboxRename(folder.path, pathWith(d))).newPath, delimiter: d };
  });
  const to = done ?? { path: pathWith(delimiter), delimiter };
  const inside = siblings.filter((f) => f.path.startsWith(folder.path + to.delimiter));
  const moves = new Map([folder, ...inside].map((f) => [f.path, to.path + f.path.slice(folder.path.length)]));
  await prisma.$transaction([
    prisma.folder.update({ where: { id }, data: { name, path: to.path } }),
    ...inside.map((f) => prisma.folder.update({ where: { id: f.id }, data: { path: moves.get(f.path)! } })),
    ...[...moves].flatMap(([from, path]) => [
      prisma.tombstone.deleteMany({ where: { accountId: folder.accountId, folderPath: from } }),
      prisma.syncActionQueue.updateMany({ where: { accountId: folder.accountId, folderPath: from }, data: { folderPath: path } }),
      prisma.syncActionQueue.updateMany({ where: { accountId: folder.accountId, targetPath: from }, data: { targetPath: path } }),
    ]),
  ]);
  await followInRules(userId, moves);
  eventBus.broadcast("folder-updated", { accountId: folder.accountId });
  return prisma.folder.findUniqueOrThrow({ where: { id } });
}

/** Rules name folders by path, so they move along with a rename. */
async function followInRules(userId: string, moves: Map<string, string>) {
  for (const rule of await prisma.mailRule.findMany({ where: { userId } })) {
    const actions = (JSON.parse(rule.actions) as { type: string; folder?: string }[]).map((a) =>
      a.folder && moves.has(a.folder) ? { ...a, folder: moves.get(a.folder) } : a,
    );
    const json = JSON.stringify(actions);
    if (json !== rule.actions) await prisma.mailRule.update({ where: { id: rule.id }, data: { actions: json } });
  }
}

/** Deletes a folder; the mail in it goes to Trash, also mail that was never synced. */
export async function deleteFolder(userId: string, id: string) {
  const { folder, siblings, delimiter } = await ownFolder(userId, id);
  if (siblings.some((f) => f.path.startsWith(folder.path + delimiter))) {
    throw new BadRequestError("Delete or move the folders inside it first");
  }
  const trash = await resolveRoleFolder(folder.accountId, "trash");
  const isGmail = siblings.some((f) => /^\[(gmail|google mail)\]/i.test(f.path));
  const messages = await prisma.message.findMany({ where: { folderId: id }, include: { folder: true } });
  // On Gmail a folder is a label: deleting it leaves the mail in All Mail.
  if (!isGmail) {
    await moveMessages(messages, trash);
    await imapWorkerPool.processActionQueue(folder.accountId);
  }
  await onServer(folder.account, async (client) => {
    const lock = await client.getMailboxLock(folder.path);
    try {
      if (!isGmail && client.mailbox && client.mailbox.exists > 0 && !(await client.messageMove("1:*", trash.path))) {
        throw new BadRequestError("The mail in this folder could not be moved to Trash, so the folder was kept");
      }
    } finally {
      lock.release();
    }
    await client.mailboxDelete(folder.path);
  });
  await prisma.folder.delete({ where: { id } });
  await refreshFolderCounts([trash.id]);
  eventBus.broadcast("folder-updated", { accountId: folder.accountId });
}
