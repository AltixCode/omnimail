import type { MailAccount, SyncActionQueue } from "@prisma/client";
import type { ImapFlow } from "imapflow";
import prisma from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { isOfflineDemoHost } from "@/lib/offline-demo-host";
import eventBus from "./event-bus";
import { isLocalPlaceholderUid } from "./sent-copy";

/**
 * Applies the user's changes to the mail server, in the order they were made.
 *
 * A moved message gets a new UID on the server. Until that is known its row
 * holds a placeholder. A finished move records the real UIDs, and later actions
 * look them up when they run: they may have been queued a moment too early.
 */

const MAX_ATTEMPTS = 3;
const MOVES = new Set(["trash", "archive", "inbox", "spam", "move"]);
const FLAGS: Record<string, ["add" | "remove", string]> = {
  "mark-read": ["add", "\\Seen"],
  "mark-unread": ["remove", "\\Seen"],
  star: ["add", "\\Flagged"],
  unstar: ["remove", "\\Flagged"],
};
const LABELS: Record<string, string> = {
  delete: "Delete",
  trash: "Move to Trash",
  archive: "Archive",
  inbox: "Move to Inbox",
  spam: "Move to Spam",
  move: "Move",
  "mark-read": "Mark read",
  "mark-unread": "Mark unread",
  star: "Star",
  unstar: "Unstar",
};

const isServerUid = (uid: number) => !isLocalPlaceholderUid(uid);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function parseUids(json: string | null): number[] {
  try {
    const value: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.filter((uid) => typeof uid === "number") : [];
  } catch {
    return [];
  }
}

/** Hides moved and deleted messages from sync until the server has caught up. */
export async function enqueueAction(params: {
  accountId: string;
  action: string;
  folderPath: string;
  targetPath?: string | null;
  uids: number[];
  targetUids?: number[];
}) {
  const { accountId, action, folderPath, targetPath, uids, targetUids } = params;
  if (action === "delete" || MOVES.has(action)) {
    await prisma.tombstone.createMany({
      data: uids.filter(isServerUid).map((uid) => ({ accountId, folderPath, uid })),
      skipDuplicates: true,
    });
  }
  return prisma.syncActionQueue.create({
    data: {
      accountId,
      action,
      folderPath,
      targetPath: targetPath || null,
      uids: JSON.stringify(uids),
      targetUids: targetUids ? JSON.stringify(targetUids) : null,
    },
  });
}

/** UIDs whose state here may be newer than what the server said at `since`. */
export async function uidsBeingChanged(accountId: string, folderPath: string, since: Date): Promise<Set<number>> {
  const items = await prisma.syncActionQueue.findMany({
    where: {
      accountId,
      OR: [{ folderPath }, { targetPath: folderPath }],
      AND: { OR: [{ status: { in: ["pending", "processing"] } }, { updatedAt: { gte: since } }] },
    },
    select: { uids: true, serverUids: true },
  });
  return new Set(items.flatMap((item) => [...parseUids(item.uids), ...parseUids(item.serverUids)]));
}

/** Runs everything queued for one account. The caller makes sure only one run is active per account. */
export async function runAccountActions(accountId: string, connect: (account: MailAccount) => ImapFlow): Promise<void> {
  const account = await prisma.mailAccount.findUnique({ where: { id: accountId } });
  if (!account) return;
  // "processing" can only be left over from a run that was cut off.
  const unfinished = { accountId, status: { in: ["pending", "processing"] } };

  // No server behind a demo account: the local change already happened.
  if (isOfflineDemoHost(account.imapHost)) {
    await prisma.syncActionQueue.updateMany({ where: unfinished, data: { status: "completed" } });
    return;
  }

  // Old, finished work. Kept for a while because later actions look moves up.
  await prisma.syncActionQueue.deleteMany({
    where: { accountId, status: { in: ["completed", "failed"] }, updatedAt: { lt: new Date(Date.now() - 30 * 86_400_000) } },
  });

  const seen: string[] = [];
  let client: ImapFlow | null = null;
  try {
    for (;;) {
      const item = await prisma.syncActionQueue.findFirst({
        where: { ...unfinished, id: { notIn: seen } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      if (!item) return;
      seen.push(item.id);
      const uids = await resolvePlaceholders(item);
      if (!uids) continue; // waits for a move that has to be tried again
      if (!uids.some(isServerUid)) {
        await prisma.syncActionQueue.update({ where: { id: item.id }, data: { status: "completed" } });
        continue;
      }
      if (!client) {
        const next = connect(account);
        try {
          await next.connect();
        } catch (err) {
          await logActivity({
            userId: account.userId,
            accountId,
            category: "action",
            action: "imap-connect",
            status: "retry",
            message: "Could not connect to apply pending changes; they stay queued",
            details: { error: errorText(err) },
          });
          next.close();
          return;
        }
        client = next;
      }
      await prisma.syncActionQueue.update({ where: { id: item.id }, data: { status: "processing" } });
      try {
        await apply(client, item, uids);
        await prisma.syncActionQueue.update({ where: { id: item.id }, data: { status: "completed", error: null } });
        await report(account, item, "success", `${LABELS[item.action] ?? item.action} ${uids.filter(isServerUid).length} message(s) on the server`);
      } catch (err) {
        await recordFailure(account, item, uids, errorText(err));
      }
    }
  } finally {
    await client?.logout().catch(() => {});
  }
}

async function apply(client: ImapFlow, item: SyncActionQueue, uids: number[]) {
  const real = uids.filter(isServerUid);
  const range = real.join(",");
  const byUid = { uid: true };
  const movesTo = MOVES.has(item.action) && item.targetPath && item.targetPath !== item.folderPath ? item.targetPath : null;
  let messageIds = new Map<number, string>();
  let moved: Awaited<ReturnType<ImapFlow["messageMove"]>> = false;

  const lock = await client.getMailboxLock(item.folderPath);
  try {
    if (movesTo) {
      // Without UIDPLUS the server does not say where a message went: look it up by Message-ID after.
      if (!client.capabilities.has("UIDPLUS")) {
        const fetched = await client.fetchAll(range, { uid: true, envelope: true }, byUid);
        messageIds = new Map(fetched.flatMap((m) => (m.envelope?.messageId ? [[m.uid, m.envelope.messageId]] : [])));
      }
      moved = await client.messageMove(range, movesTo, byUid);
      if (!moved) {
        // Usually the folder exists only here (a new Archive). An existing folder is left as it is.
        await client.mailboxCreate(movesTo).catch(() => null);
        moved = await client.messageMove(range, movesTo, byUid);
      }
      if (!moved) throw new Error(`The mail server refused to move to ${movesTo}`);
    } else if (item.action === "delete" || item.action === "trash") {
      if (!(await client.messageDelete(range, byUid))) throw new Error("The mail server refused to delete");
    } else {
      const change = FLAGS[item.action];
      if (!change) return;
      const [how, flag] = change;
      const ok =
        how === "add"
          ? await client.messageFlagsAdd(range, [flag], byUid)
          : await client.messageFlagsRemove(range, [flag], byUid);
      if (!ok) throw new Error("The mail server refused the change");
    }
  } finally {
    lock.release();
  }

  if (!movesTo || !moved) return;
  const newUids = new Map(moved.uidMap ?? []);
  if (messageIds.size > 0) {
    const target = await client.getMailboxLock(movesTo);
    try {
      for (const [uid, messageId] of messageIds) {
        const found = await client.search({ header: { "message-id": messageId } }, byUid);
        if (Array.isArray(found) && found.length > 0) newUids.set(uid, Math.max(...found));
      }
    } finally {
      target.release();
    }
  }
  await adoptServerUids(item, movesTo, uids, newUids);
}

async function adoptServerUids(item: SyncActionQueue, path: string, uids: number[], newUids: Map<number, number>) {
  const placeholders = parseUids(item.targetUids);
  const serverUids = placeholders.map((_, i) => newUids.get(uids[i]!) ?? 0);
  await prisma.syncActionQueue.update({ where: { id: item.id }, data: { serverUids: JSON.stringify(serverUids) } });
  for (const [i, uid] of serverUids.entries()) {
    if (uid === 0) continue;
    await prisma.message.updateMany({
      where: { accountId: item.accountId, folder: { path }, uid: placeholders[i]! },
      data: { uid },
    });
  }
}

/** The item's UIDs with real ones for the placeholders, or null while the move that reveals them is unfinished. */
async function resolvePlaceholders(item: SyncActionQueue): Promise<number[] | null> {
  const uids = parseUids(item.uids);
  const waiting = uids.filter(isLocalPlaceholderUid);
  if (waiting.length === 0) return uids;
  const moves = await prisma.syncActionQueue.findMany({
    where: {
      accountId: item.accountId,
      targetPath: item.folderPath,
      OR: waiting.map((uid) => ({ targetUids: { contains: String(uid) } })),
    },
  });
  const known = new Map<number, number>();
  for (const move of moves) {
    const placeholders = parseUids(move.targetUids);
    if (move.status === "pending" && placeholders.some((uid) => waiting.includes(uid))) return null;
    for (const [i, uid] of parseUids(move.serverUids).entries()) if (uid > 0) known.set(placeholders[i]!, uid);
  }
  const resolved = uids.map((uid) => known.get(uid) ?? uid);
  if (item.action === "delete" || MOVES.has(item.action)) {
    await prisma.tombstone.createMany({
      data: resolved.filter(isServerUid).map((uid) => ({ accountId: item.accountId, folderPath: item.folderPath, uid })),
      skipDuplicates: true,
    });
  }
  return resolved;
}

async function recordFailure(account: MailAccount, item: SyncActionQueue, uids: number[], error: string) {
  const retries = item.retries + 1;
  const giveUp = retries >= MAX_ATTEMPTS;
  await prisma.syncActionQueue.update({
    where: { id: item.id },
    data: { status: giveUp ? "failed" : "pending", retries, error },
  });
  if (giveUp) await showServerState(item, uids);
  const label = LABELS[item.action] ?? item.action;
  await report(
    account,
    item,
    giveUp ? "failure" : "retry",
    giveUp
      ? `${label} failed on the server after ${retries} attempts: ${error}`
      : `${label} failed on the server; will retry (attempt ${retries} of ${MAX_ATTEMPTS})`,
    error,
  );
}

/** The change will not happen: put moved mail back where the server still has it. */
async function showServerState(item: SyncActionQueue, uids: number[]) {
  const real = uids.filter(isServerUid);
  await prisma.tombstone.deleteMany({
    where: { accountId: item.accountId, folderPath: item.folderPath, uid: { in: real } },
  });
  const source = await prisma.folder.findUnique({
    where: { accountId_path: { accountId: item.accountId, path: item.folderPath } },
  });
  if (!source || !item.targetPath) return;
  const placeholders = parseUids(item.targetUids);
  for (const [i, uid] of uids.entries()) {
    const placeholder = placeholders[i];
    if (placeholder === undefined || !isServerUid(uid)) continue;
    const row = await prisma.message.findFirst({
      where: { accountId: item.accountId, folder: { path: item.targetPath }, uid: placeholder },
      select: { id: true },
    });
    if (!row) continue;
    await prisma.message.update({ where: { id: row.id }, data: { folderId: source.id, uid } });
    eventBus.broadcast("message-updated", { id: row.id, folderId: source.id });
  }
}

const report = (
  account: MailAccount,
  item: SyncActionQueue,
  status: "success" | "failure" | "retry",
  message: string,
  error?: string,
) =>
  logActivity({
    userId: account.userId,
    accountId: account.id,
    category: "action",
    action: item.action,
    status,
    message,
    details: { folder: item.folderPath, target: item.targetPath, ...(error ? { error } : {}) },
    correlationId: item.id,
  });
