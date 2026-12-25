import type { Attachment, MailAccount, Message } from "@prisma/client";
import type { ImapFlow } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer";
import prisma from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { isOfflineDemoHost } from "@/lib/offline-demo-host";
import { enqueueAction } from "./action-queue";
import { appendToFolder } from "./append";
import { isLocalPlaceholderUid, nextPlaceholderUid } from "./sent-copy";

/**
 * Keeps the server's Drafts folder in step with drafts written here.
 *
 * A draft that still has to be uploaded holds a placeholder UID, which sync
 * never treats as deleted. Every save gets a new Message-ID, so an upload that
 * was overtaken by a newer save is recognised and removed again.
 */

const DRAFT_FLAGS = JSON.stringify(["\\Draft"]);

/** Older versions gave drafts a made-up positive UID that means nothing to the server. */
const hasMadeUpUid = (row: Pick<Message, "uid" | "messageId" | "flags">) =>
  row.uid > 0 && row.messageId === null && row.flags === DRAFT_FLAGS;

export const isOnServer = (row: Pick<Message, "uid" | "messageId" | "flags">) =>
  !isLocalPlaceholderUid(row.uid) && !hasMadeUpUid(row);

const isMessageId = (value: string | null): value is string => /^<[^<>\s]+>$/.test(value ?? "");

function addresses(json: string | null): string[] {
  try {
    const value: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function buildDraft(account: MailAccount, draft: Message & { attachments: Attachment[] }): Promise<Buffer> {
  const thread = [draft.threadId, draft.replyTo].filter(isMessageId);
  const node = new MailComposer({
    from: { name: account.label || "", address: account.emailAddress },
    to: addresses(draft.toAddresses),
    cc: addresses(draft.ccAddresses),
    bcc: addresses(draft.bccAddresses),
    subject: draft.subject ?? "",
    text: draft.bodyText ?? "",
    html: draft.bodyHtml || undefined,
    date: draft.date,
    messageId: draft.messageId ?? undefined,
    inReplyTo: isMessageId(draft.replyTo) ? draft.replyTo : undefined,
    references: thread.length > 0 ? [...new Set(thread)] : undefined,
    attachments: draft.attachments.map((att) => ({
      filename: att.filename,
      contentType: att.contentType,
      content: Buffer.from(att.dataBase64 ?? "", "base64"),
    })),
  }).compile();
  (node as unknown as { keepBcc: boolean }).keepBcc = true;
  return node.build();
}

export const newDraftId = (emailAddress: string) => `<${crypto.randomUUID()}@${emailAddress.split("@")[1] || "localhost"}>`;

/** Uploads every draft of the account that the server does not have yet. */
export async function uploadDrafts(accountId: string, connect: (account: MailAccount) => ImapFlow): Promise<void> {
  const account = await prisma.mailAccount.findUnique({ where: { id: accountId } });
  if (!account?.syncActive || isOfflineDemoHost(account.imapHost)) return;

  const drafts = await prisma.message.findMany({
    where: { accountId, flags: DRAFT_FLAGS, OR: [{ uid: { lte: 0 } }, { messageId: null }] },
    include: { attachments: true, folder: true },
  });
  if (drafts.length === 0) return;
  for (const draft of drafts.filter((d) => d.messageId === null)) {
    draft.messageId = newDraftId(account.emailAddress);
    draft.uid = nextPlaceholderUid();
    await prisma.message.updateMany({ where: { id: draft.id, messageId: null }, data: { messageId: draft.messageId, uid: draft.uid } });
  }

  const client = connect(account);
  try {
    await client.connect();
    for (const draft of drafts) {
      try {
        await upload(client, account, draft);
      } catch (err) {
        await logActivity({
          userId: account.userId,
          accountId,
          category: "sync",
          action: "draft-upload",
          status: "retry",
          message: "Could not save a draft on the mail server; it is kept here and tried again",
          details: { folder: draft.folder.path, error: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

type PendingDraft = Message & { attachments: Attachment[]; folder: { path: string } };

async function upload(client: ImapFlow, account: MailAccount, draft: PendingDraft) {
  const { path } = draft.folder;
  // An earlier attempt may have arrived although its answer got lost.
  const uid = (await findOnServer(client, path, draft.messageId!)) ?? (await append(client, account, draft));
  if (!uid) throw new Error(`The mail server did not accept the draft in ${path}`);
  const { count } = await prisma.message.updateMany({
    where: { id: draft.id, messageId: draft.messageId, uid: draft.uid },
    data: { uid },
  });
  if (count > 0) return;
  // Sync may have matched the row to this very copy; otherwise it was edited, sent or deleted meanwhile.
  const matched = await prisma.message.count({ where: { id: draft.id, messageId: draft.messageId, uid } });
  if (matched === 0) await enqueueAction({ accountId: account.id, action: "delete", folderPath: path, uids: [uid] });
}

async function append(client: ImapFlow, account: MailAccount, draft: PendingDraft) {
  const { path } = draft.folder;
  const done = await appendToFolder(client, path, await buildDraft(account, draft), ["\\Draft", "\\Seen"], draft.date);
  if (!done) return undefined;
  return done.uid ?? findOnServer(client, path, draft.messageId!);
}

async function findOnServer(client: ImapFlow, path: string, messageId: string): Promise<number | undefined> {
  // A folder that exists only here so far cannot hold the draft.
  const lock = await client.getMailboxLock(path).catch(() => null);
  if (!lock) return undefined;
  try {
    const found = await client.search({ header: { "message-id": messageId } }, { uid: true });
    return Array.isArray(found) && found.length > 0 ? Math.max(...found) : undefined;
  } finally {
    lock.release();
  }
}
