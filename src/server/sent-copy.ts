import prisma from "@/lib/db";
import { logActivity } from "@/lib/activity-log";
import { snippetOf } from "@/lib/db-text";
import { retryWithBackoff, RetryableError } from "@/lib/retry";
import eventBus from "./event-bus";

/**
 * Making a sent message show up in Sent, reliably.
 *
 * Why it used to go missing: the local copy got a made-up UID (last UID + 1)
 * and was never put on the mail server. The next IMAP sync of Sent saw a UID
 * the server did not have and deleted the row as "expunged elsewhere"; on
 * Gmail, the server's own copy was then skipped as a duplicate of that row by
 * Message-ID, so the message vanished from both.
 *
 * Now:
 * 1. Providers whose SMTP files a Sent copy itself (Gmail/Workspace, Microsoft
 *    365) are left alone; everywhere else the exact MIME that was sent is
 *    APPENDed to the server's Sent folder (with retries).
 * 2. The local row takes the server's UID when the server reports it (UIDPLUS);
 *    otherwise it gets a negative placeholder UID, which no server ever uses.
 * 3. Sync never deletes a placeholder, and when the server copy turns up it
 *    adopts the server UID by Message-ID instead of storing a second copy.
 */

export interface SentAccount {
  id: string;
  userId: string;
  emailAddress: string;
  label: string | null;
  imapHost: string;
  smtpHost: string;
}

export interface SentMessageData {
  messageId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText?: string | null;
  bodyHtml?: string | null;
  date: Date;
  threadId?: string | null;
  attachments?: Array<{ filename: string; content: string; contentType: string }>;
}

export type AppendToServer = (path: string, raw: Buffer) => Promise<{ uid?: number } | false>;

export interface SentCopyResult {
  stored: boolean;
  serverCopy: "appended" | "provider" | "local-only";
  messageRowId?: string;
  folderId?: string;
  uid?: number;
  error?: string;
}

const PROVIDER_SAVES = [/gmail\.com$/i, /googlemail\.com$/i, /\.google\.com$/i, /office365\.com$/i, /outlook\.com$/i, /\.live\.com$/i, /hotmail\.com$/i];

export function providerAutoSavesSent(acc: { imapHost: string; smtpHost: string; emailAddress: string }): boolean {
  const hosts = [acc.imapHost, acc.smtpHost].map((h) => (h || "").trim().toLowerCase());
  return hosts.some((h) => PROVIDER_SAVES.some((re) => re.test(h)));
}

const SENT_NAME = /^(sent|sent items|sent mail|sent messages|gesendet|gesendete elemente|envoy[ée]s|enviados|inviata|posta inviata|verzonden)$/i;

function leafName(f: { name: string; path: string }): string {
  const fromPath = f.path.split(/[/.]/).pop() || f.path;
  return (f.name || fromPath).trim();
}

export function pickSentFolder<T extends { name: string; path: string; specialUse: string | null }>(folders: T[]): T | null {
  const special = folders.find((f) => f.specialUse === "\\Sent");
  if (special) return special;
  return (
    folders.find((f) => SENT_NAME.test(leafName(f))) ??
    folders.find((f) => SENT_NAME.test((f.path.split(/[/.]/).pop() || "").trim())) ??
    null
  );
}

export const isLocalPlaceholderUid = (uid: number) => uid <= 0;

let lastPlaceholder = 0;
/** Negative and never repeated by this process; real IMAP UIDs are always > 0. */
export function nextPlaceholderUid(): number {
  const fromClock = -(Math.floor(Date.now() / 1000) % 2_000_000) * 1000 - 1;
  lastPlaceholder = Math.min(lastPlaceholder - 1, fromClock);
  return lastPlaceholder;
}

export async function resolveSentFolder(accountId: string) {
  const folders = await prisma.folder.findMany({ where: { accountId } });
  const found = pickSentFolder(folders);
  if (found) return found;
  return prisma.folder.upsert({
    where: { accountId_path: { accountId, path: "Sent" } },
    update: { specialUse: "\\Sent" },
    create: { accountId, name: "Sent", path: "Sent", specialUse: "\\Sent" },
  });
}

export async function storeSentCopy(params: {
  account: SentAccount;
  raw: Buffer;
  message: SentMessageData;
  correlationId?: string;
  appendToServer?: AppendToServer;
  retryDelaysMs?: number[];
}): Promise<SentCopyResult> {
  const { account, message, correlationId } = params;
  const log = (action: string, status: "success" | "failure" | "retry" | "info", text: string, details?: unknown) =>
    logActivity({ userId: account.userId, accountId: account.id, category: "send", action, status, message: text, details, correlationId });

  let folder;
  try {
    folder = await resolveSentFolder(account.id);
  } catch (err) {
    await log("sent-copy-store", "failure", "Could not find or create the Sent folder", { error: errorText(err) });
    return { stored: false, serverCopy: "local-only", error: errorText(err) };
  }

  let serverCopy: SentCopyResult["serverCopy"] = "local-only";
  let uid: number | undefined;
  let appendError: string | undefined;

  if (providerAutoSavesSent(account)) {
    serverCopy = "provider";
    await log("sent-copy-append", "info", `Server files its own Sent copy; not appending to ${folder.path}`);
  } else if (params.appendToServer) {
    const append = params.appendToServer;
    try {
      const res = await retryWithBackoff(
        async () => {
          try {
            return await append(folder.path, params.raw);
          } catch (err) {
            throw new RetryableError(errorText(err));
          }
        },
        {
          delaysMs: params.retryDelaysMs ?? [2000, 5000],
          onRetry: (attempt, err, delay) =>
            void log("sent-copy-append", "retry", `Saving to server ${folder.path} failed; retry ${attempt} in ${Math.round(delay / 1000)}s`, {
              error: errorText(err),
            }),
        },
      );
      if (res) {
        serverCopy = "appended";
        uid = typeof res.uid === "number" && res.uid > 0 ? res.uid : undefined;
        await log("sent-copy-append", "success", `Saved to server folder ${folder.path}`, { uid: uid ?? null });
      } else {
        appendError = "Server did not accept the Sent copy";
        await log("sent-copy-append", "failure", appendError, { folder: folder.path });
      }
    } catch (err) {
      appendError = errorText(err);
      await log("sent-copy-append", "failure", `Could not save to server folder ${folder.path}; kept a local copy`, { error: appendError });
    }
  }

  const effectiveUid = uid ?? nextPlaceholderUid();
  const hasAttachments = Boolean(message.attachments?.length);
  const snippet = snippetOf((message.bodyText || message.subject || "").replace(/\s+/g, " ").trim());

  try {
    const row = await retryWithBackoff(
      async () => {
        try {
          return await prisma.message.create({
            data: {
              accountId: account.id,
              folderId: folder.id,
              uid: effectiveUid,
              messageId: message.messageId,
              threadId: message.threadId || message.messageId,
              fromAddress: account.emailAddress,
              fromName: account.label || null,
              toAddresses: JSON.stringify(message.to),
              ccAddresses: message.cc?.length ? JSON.stringify(message.cc) : null,
              bccAddresses: message.bcc?.length ? JSON.stringify(message.bcc) : null,
              subject: message.subject,
              date: message.date,
              snippet,
              bodyText: message.bodyText || "",
              bodyHtml: message.bodyHtml || "",
              isRead: true,
              isStarred: false,
              hasAttachments,
              attachments: hasAttachments
                ? {
                    create: message.attachments!.map((att) => ({
                      filename: att.filename,
                      contentType: att.contentType,
                      size: Math.round((att.content.length * 3) / 4),
                      dataBase64: att.content,
                    })),
                  }
                : undefined,
            },
            include: { attachments: { select: { id: true, filename: true, contentType: true, size: true } } },
          });
        } catch (err) {
          throw new RetryableError(errorText(err));
        }
      },
      { delaysMs: params.retryDelaysMs?.length ? params.retryDelaysMs : [500, 2000] },
    );

    const totalCount = await prisma.message.count({ where: { folderId: folder.id } });
    await prisma.folder.update({ where: { id: folder.id }, data: { totalCount } });

    eventBus.broadcast("new-message", {
      accountId: account.id,
      folderId: folder.id,
      isSent: true,
      isBackfill: true,
      message: {
        id: row.id,
        accountId: account.id,
        folderId: folder.id,
        uid: row.uid,
        messageId: row.messageId,
        threadId: row.threadId,
        fromAddress: row.fromAddress,
        fromName: row.fromName,
        toAddresses: row.toAddresses,
        subject: row.subject,
        date: row.date.toISOString(),
        snippet: row.snippet,
        isRead: true,
        isStarred: false,
        hasAttachments: row.hasAttachments,
        account: { label: account.label, emailAddress: account.emailAddress },
        folder: { name: folder.name, specialUse: folder.specialUse },
        attachments: row.attachments,
      },
    });
    eventBus.broadcast("folder-updated", { accountId: account.id, folderId: folder.id, totalCount });

    await log("sent-copy-store", "success", `Shown in ${folder.name}`, {
      folder: folder.path,
      serverCopy,
      uid: row.uid,
    });
    return { stored: true, serverCopy, messageRowId: row.id, folderId: folder.id, uid: row.uid, error: appendError };
  } catch (err) {
    await log("sent-copy-store", "failure", "Sent, but the copy could not be saved to Sent", { error: errorText(err) });
    return { stored: false, serverCopy, folderId: folder.id, error: errorText(err) };
  }
}

/**
 * Called by sync for a server message missing locally: if this folder holds a
 * placeholder with the same Message-ID, give it the server UID and report true
 * (the caller then skips downloading a duplicate).
 */
export async function adoptPlaceholder(params: {
  folderId: string;
  uid: number;
  rfcMessageId: string | null;
  gmailMessageId: string | null;
}): Promise<boolean> {
  if (!params.rfcMessageId) return false;
  const placeholder = await prisma.message.findFirst({
    where: { folderId: params.folderId, messageId: params.rfcMessageId, uid: { lte: 0 } },
    select: { id: true },
  });
  if (!placeholder) return false;
  await prisma.message.update({
    where: { id: placeholder.id },
    data: { uid: params.uid, ...(params.gmailMessageId ? { gmailMessageId: params.gmailMessageId } : {}) },
  });
  return true;
}

/**
 * Rows to delete because the server no longer lists them. Placeholders are
 * excluded (the server never had their UID), and an empty listing deletes
 * nothing, since an empty answer is more often a glitch than an emptied folder.
 */
export function planExpungedMessages<T extends { uid: number }>(existing: T[], remoteUids: Set<number>): T[] {
  if (remoteUids.size === 0) return [];
  return existing.filter((m) => !isLocalPlaceholderUid(m.uid) && !remoteUids.has(m.uid));
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Which "side" of the mailbox a folder is on, for Message-ID dedupe. A message
 * you send to yourself (or Cc yourself on) exists twice on a normal IMAP server:
 * once in Sent, once in Inbox. Those are both real, so Message-ID matching only
 * collapses copies on the same side. Gmail's label views of one message are
 * still collapsed by X-GM-MSGID, which is separate.
 */
export function dedupeSide(specialUse: string | null | undefined): "sent" | "received" {
  return specialUse === "\\Sent" ? "sent" : "received";
}
