import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { Attachment, Folder, MailAccount, Message } from "@prisma/client";
import prisma from "@/lib/db";
import { decryptSecret } from "@/lib/crypto";

export type StoredAttachment = Attachment & {
  message: Message & { account: MailAccount; folder: Folder | null };
};

/** The attachment's bytes, fetched from the mail server and cached if needed. */
export async function loadAttachmentBase64(attachment: StoredAttachment): Promise<string | null> {
  if (attachment.dataBase64) return attachment.dataBase64;

  const msg = attachment.message;
  const account = msg.account;
  try {
    let password = decryptSecret(account.imapPassEnc);
    if (account.imapHost.includes("gmail.com") && password) {
      const clean = password.replace(/\s+/g, "");
      if (clean.length === 16) password = clean;
    }
    const client = new ImapFlow({
      host: account.imapHost,
      port: account.imapPort,
      secure: account.imapSecure,
      auth: { user: account.imapUser, pass: password },
      logger: false,
    });
    client.on("error", () => {});

    await client.connect();
    const lock = await client.getMailboxLock(msg.folder?.path || "INBOX");
    try {
      const download = await client.download(String(msg.uid), undefined, { uid: true });
      if (!download?.content) return null;
      const parsed = await simpleParser(download.content);
      const found = parsed.attachments.find(
        (att) => att.filename === attachment.filename || att.cid === attachment.contentId,
      );
      if (!found?.content) return null;
      const dataBase64 = found.content.toString("base64");
      await prisma.attachment.update({ where: { id: attachment.id }, data: { dataBase64 } }).catch(() => {});
      return dataBase64;
    } finally {
      lock.release();
      await client.logout();
    }
  } catch (err) {
    console.error(`Failed to fetch attachment ${attachment.id} from IMAP:`, err);
    return null;
  }
}

export class AttachmentUnavailableError extends Error {
  readonly status = 400;
}

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  size?: number;
  content?: string;
  /** Forwarding: copy the bytes of this stored attachment instead of uploading them. */
  sourceAttachmentId?: string;
}

/** Fills in the content of forwarded attachments; only the user's own can be named. */
export async function resolveAttachments(
  userId: string,
  attachments: OutgoingAttachment[] | undefined,
): Promise<Array<{ filename: string; contentType: string; size: number; content: string }> | undefined> {
  if (!attachments) return undefined;
  return Promise.all(
    attachments.map(async (att) => {
      let content = att.content ?? "";
      if (att.sourceAttachmentId) {
        const stored = await prisma.attachment.findFirst({
          where: { id: att.sourceAttachmentId, message: { account: { userId } } },
          include: { message: { include: { account: true, folder: true } } },
        });
        const data = stored ? await loadAttachmentBase64(stored) : null;
        if (!data) {
          throw new AttachmentUnavailableError(
            `The attachment "${att.filename}" could not be copied from the original message.`,
          );
        }
        content = data;
      }
      return {
        filename: att.filename,
        contentType: att.contentType,
        size: att.size || Math.round((content.length * 3) / 4),
        content,
      };
    }),
  );
}
