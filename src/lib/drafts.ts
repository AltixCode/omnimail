import prisma from "./db";
import { snippetOf } from "./db-text";
import eventBus from "@/server/event-bus";
import imapWorkerPool from "@/server/imap-worker";
import { AttachmentUnavailableError, loadAttachmentBase64 } from "@/server/attachment-content";
import { isOnServer, newDraftId } from "@/server/draft-upload";
import { nextPlaceholderUid } from "@/server/sent-copy";
import { NotFoundError } from "./bad-request";
import { pickFolder } from "./folder-roles";
import { cleanRedundantListMarkers } from "./paste-handler";

export interface SaveDraftParams {
  draftId?: string | null;
  accountId: string;
  to?: string[] | string;
  cc?: string[] | string;
  bcc?: string[] | string;
  subject?: string;
  bodyText?: string;
  bodyHtml?: string;
  inReplyTo?: string;
  references?: string;
  threadId?: string;
  attachments?: Array<{
    filename: string;
    contentType: string;
    size: number;
    content: string; // base64
  }>;
}

export async function saveDraft(userId: string, params: SaveDraftParams) {
  const account = await prisma.mailAccount.findUnique({
    where: { id: params.accountId },
  });

  if (!account || account.userId !== userId) {
    throw new NotFoundError("Account not found");
  }

  let draftsFolder = pickFolder("drafts", await prisma.folder.findMany({ where: { accountId: account.id } }));

  if (!draftsFolder) {
    draftsFolder = await prisma.folder.create({
      data: {
        accountId: account.id,
        name: "Drafts",
        path: "Drafts",
        specialUse: "\\Drafts",
      },
    });
  }

  // Parse recipient arrays
  const toArray = Array.isArray(params.to)
    ? params.to
    : params.to
    ? params.to.split(/[,;]/).map((s) => s.trim().replace(/^<|>$/g, "")).filter(Boolean)
    : [];

  const ccArray = Array.isArray(params.cc)
    ? params.cc
    : params.cc
    ? params.cc.split(/[,;]/).map((s) => s.trim().replace(/^<|>$/g, "")).filter(Boolean)
    : [];

  const bccArray = Array.isArray(params.bcc)
    ? params.bcc
    : params.bcc
    ? params.bcc.split(/[,;]/).map((s) => s.trim().replace(/^<|>$/g, "")).filter(Boolean)
    : [];

  const snippet = snippetOf(params.bodyText || params.subject || "");
  const hasAttachments = Boolean(params.attachments && params.attachments.length > 0);
  const now = new Date();
  const cleanedHtml = params.bodyHtml ? cleanRedundantListMarkers(params.bodyHtml) : "";

  // If draftId is provided, check if it exists and belongs to this user
  if (params.draftId) {
    const existing = await prisma.message.findUnique({
      where: { id: params.draftId },
      include: { account: true, folder: true, attachments: true },
    });

    if (existing && existing.account.userId === userId) {
      // The server's copy is replaced below, and these bytes exist only there.
      if (!Array.isArray(params.attachments)) {
        for (const attachment of existing.attachments) {
          if (!(await loadAttachmentBase64({ ...attachment, message: existing }))) {
            throw new AttachmentUnavailableError(`The attachment "${attachment.filename}" could not be read from the mail server.`);
          }
        }
      }

      // Update existing draft
      // Delete old attachments whenever an attachments array is provided (including [] to clear)
      if (Array.isArray(params.attachments)) {
        await prisma.attachment.deleteMany({
          where: { messageId: existing.id },
        });
      }

      const updated = await prisma.message.update({
        where: { id: existing.id },
        data: {
          accountId: account.id,
          folderId: draftsFolder.id,
          fromAddress: account.emailAddress,
          fromName: account.label || null,
          uid: nextPlaceholderUid(),
          messageId: newDraftId(account.emailAddress),
          flags: JSON.stringify(["\\Draft"]),
          toAddresses: JSON.stringify(toArray),
          ccAddresses: ccArray.length > 0 ? JSON.stringify(ccArray) : null,
          bccAddresses: bccArray.length > 0 ? JSON.stringify(bccArray) : null,
          subject: params.subject || "",
          bodyText: params.bodyText || "",
          bodyHtml: cleanedHtml,
          snippet,
          date: now,
          hasAttachments: Array.isArray(params.attachments) ? hasAttachments : existing.attachments.length > 0,
          replyTo: params.inReplyTo || undefined,
          threadId: params.threadId || params.inReplyTo || undefined,
          attachments:
            hasAttachments && params.attachments
              ? {
                  create: params.attachments.map((att) => ({
                    filename: att.filename,
                    contentType: att.contentType,
                    size: att.size || Math.round((att.content.length * 3) / 4),
                    dataBase64: att.content,
                  })),
                }
              : undefined,
        },
        include: {
          folder: true,
          account: {
            select: {
              id: true,
              label: true,
              emailAddress: true,
            },
          },
        },
      });

      if (isOnServer(existing)) {
        await imapWorkerPool.queueAction({ accountId: existing.accountId, action: "delete", folderPath: existing.folder.path, uids: [existing.uid] });
      }
      imapWorkerPool.scheduleDraftUpload(account.id);

      eventBus.broadcast("message-updated", {
        id: updated.id,
        folderId: updated.folderId,
        accountId: updated.accountId,
        subject: updated.subject,
        date: updated.date.toISOString(),
        isDraft: true,
      });

      return updated;
    }
  }

  // Create new draft
  const newDraft = await prisma.message.create({
    data: {
      accountId: account.id,
      folderId: draftsFolder.id,
      uid: nextPlaceholderUid(),
      messageId: newDraftId(account.emailAddress),
      fromAddress: account.emailAddress,
      fromName: account.label || null,
      toAddresses: JSON.stringify(toArray),
      ccAddresses: ccArray.length > 0 ? JSON.stringify(ccArray) : null,
      bccAddresses: bccArray.length > 0 ? JSON.stringify(bccArray) : null,
      subject: params.subject || "",
      bodyText: params.bodyText || "",
      bodyHtml: cleanedHtml,
      snippet,
      date: now,
      flags: JSON.stringify(["\\Draft"]),
      isRead: true,
      isStarred: false,
      hasAttachments,
      replyTo: params.inReplyTo || undefined,
      threadId: params.threadId || params.inReplyTo || undefined,
      attachments:
        hasAttachments && params.attachments
          ? {
              create: params.attachments.map((att) => ({
                filename: att.filename,
                contentType: att.contentType,
                size: att.size || Math.round((att.content.length * 3) / 4),
                dataBase64: att.content,
              })),
            }
          : undefined,
    },
    include: {
      folder: true,
      account: {
        select: {
          id: true,
          label: true,
          emailAddress: true,
        },
      },
    },
  });

  // Update folder total count
  await prisma.folder.update({
    where: { id: draftsFolder.id },
    data: {
      totalCount: { increment: 1 },
    },
  });

  imapWorkerPool.scheduleDraftUpload(account.id);

  eventBus.broadcast("new-message", {
    id: newDraft.id,
    folderId: newDraft.folderId,
    accountId: newDraft.accountId,
    subject: newDraft.subject,
    date: newDraft.date.toISOString(),
    isDraft: true,
  });

  return newDraft;
}

export async function deleteDraft(userId: string, draftId: string) {
  if (!draftId) return { success: false, error: "Draft ID required" };

  const message = await prisma.message.findUnique({
    where: { id: draftId },
    include: {
      folder: true,
      account: { select: { userId: true } },
    },
  });

  if (!message || message.account.userId !== userId) {
    return { success: false, error: "Draft not found or access denied" };
  }

  // Delete message and its attachments
  await prisma.attachment.deleteMany({
    where: { messageId: draftId },
  });

  await prisma.message.delete({
    where: { id: draftId },
  });

  if (isOnServer(message)) {
    await imapWorkerPool.queueAction({ accountId: message.accountId, action: "delete", folderPath: message.folder.path, uids: [message.uid] });
  }

  // Decrement folder count if greater than 0
  if (message.folder.totalCount > 0) {
    await prisma.folder.update({
      where: { id: message.folderId },
      data: {
        totalCount: { decrement: 1 },
      },
    });
  }

  eventBus.broadcast("message-deleted", {
    id: draftId,
    folderId: message.folderId,
    accountId: message.accountId,
  });

  return { success: true };
}
