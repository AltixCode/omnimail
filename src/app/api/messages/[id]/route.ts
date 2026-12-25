import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import eventBus from "@/server/event-bus";
import { apiError } from "@/lib/api-error";
import { folderRole } from "@/lib/folder-roles";
import { deleteForGood, learnSenders, moveMessages, queueForMessages, refreshFolderCounts, resolveRoleFolder } from "@/server/move-messages";
import scheduledEmailWorker from "@/server/scheduled-worker";
import {
  parseCalendarInviteFromAttachments,
  getExistingEventRsvp,
} from "@/lib/calendar-invite";
import { getOrCreateDefaultUser } from "@/lib/user";
import { deduplicateThreadMessages } from "@/lib/message-deduplication";
import { connectedThread, threadLinkIds } from "@/lib/thread";
import { parseListUnsubscribe } from "@/lib/list-unsubscribe";

export const dynamic = "force-dynamic";

const MAX_THREAD_MESSAGES = 50;
const OWNED_WITH_FOLDER = { folder: true, account: { select: { userId: true } } } as const;
const ATTACHMENT_META = {
  id: true,
  filename: true,
  contentType: true,
  size: true,
  contentId: true,
} as const;
const MAX_THREAD_CANDIDATES = 200;
const THREAD_INCLUDE = {
  account: { select: { id: true, userId: true, label: true, emailAddress: true } },
  folder: { select: { id: true, name: true, path: true, specialUse: true } },
  attachments: { select: ATTACHMENT_META },
} as const;

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    if (id.startsWith("sched_")) {
      const scheduledMessage = await scheduledEmailWorker.getScheduledEmailDetail(
        id,
        user.id,
      );
      if (!scheduledMessage) {
        return NextResponse.json({ error: "Scheduled email not found" }, { status: 404 });
      }
      return NextResponse.json({
        message: scheduledMessage,
        thread: [scheduledMessage],
      });
    }

    const message = await prisma.message.findUnique({
      where: { id },
      include: {
        account: {
          select: {
            id: true,
            userId: true,
            label: true,
            emailAddress: true,
          },
        },
        folder: {
          select: {
            id: true,
            name: true,
            path: true,
            specialUse: true,
          },
        },
        attachments: { select: ATTACHMENT_META },
      },
    });

    if (!message || message.account.userId !== user.id) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    // Without thread headers, only the same subject (with or without reply
    // prefixes) belongs together; "contains" joined every "Invoice …" mail.
    const cleanSubject = (message.subject || "")
      .replace(/^((re|fwd|fw):\s*)+/i, "")
      .trim();
    const links = threadLinkIds(message);
    const threadConditions: any[] = [];
    if (links.length > 0) {
      threadConditions.push({ threadId: { in: links } }, { messageId: { in: links } });
      // Older rows may only be linked through References; these are candidates
      // and still need a shared id to be kept.
      if (cleanSubject.length > 2) {
        threadConditions.push({
          accountId: message.accountId,
          subject: { endsWith: cleanSubject, mode: "insensitive" as const },
        });
      }
    } else if (cleanSubject.length > 2) {
      threadConditions.push({
        accountId: message.accountId,
        OR: ["", "Re: ", "Fwd: ", "Fw: "].map((prefix) => ({
          subject: { equals: `${prefix}${cleanSubject}`, mode: "insensitive" as const },
        })),
      });
    }

    let threadMessages: (typeof message)[] = [message];

    if (threadConditions.length > 0) {
      const candidates = await prisma.message.findMany({
        where: {
          AND: [{ OR: threadConditions }, { account: { userId: user.id } }],
        },
        include: THREAD_INCLUDE,
        orderBy: { date: "desc" },
        take: MAX_THREAD_CANDIDATES,
      });
      // A stored thread id may be only the direct parent: walk the links.
      const pool = new Map(candidates.map((m) => [m.id, m]));
      let frontier = candidates;
      for (let round = 0; links.length > 0 && round < 10 && frontier.length > 0; round++) {
        const ids = [...new Set(frontier.flatMap(threadLinkIds))];
        frontier = await prisma.message.findMany({
          where: {
            id: { notIn: [...pool.keys()] },
            account: { userId: user.id },
            OR: [{ threadId: { in: ids } }, { messageId: { in: ids } }],
          },
          include: THREAD_INCLUDE,
          orderBy: { date: "desc" },
          take: MAX_THREAD_CANDIDATES,
        });
        frontier.forEach((m) => pool.set(m.id, m));
      }
      const found = (links.length > 0 ? connectedThread(message, [...pool.values()]) : candidates)
        .toSorted((a, b) => b.date.getTime() - a.date.getTime())
        .slice(0, MAX_THREAD_MESSAGES);
      found.reverse();

      if (found.length > 0) {
        const map = new Map<string, typeof message>();
        for (const m of found) {
          map.set(m.id, m);
        }
        map.set(message.id, message);
        threadMessages = deduplicateThreadMessages(
          Array.from(map.values()),
          message.id,
        );
      }
    }

    // Attachment bytes stay in the database: clients download by id. The two
    // exceptions are invites (parsed here) and drafts (re-attached on edit).
    const ids = [message.id, ...threadMessages.map((m) => m.id)];
    const calendarData = await prisma.attachment.findMany({
      where: {
        messageId: { in: ids },
        OR: [
          { contentType: { contains: "calendar", mode: "insensitive" } },
          { filename: { endsWith: ".ics", mode: "insensitive" } },
        ],
      },
      select: { id: true, dataBase64: true },
    });
    const calendarBytes = new Map(calendarData.map((a) => [a.id, a.dataBase64]));

    const isDraft =
      message.folder?.specialUse === "\\Drafts" ||
      /draft/i.test(message.folder?.name ?? "") ||
      message.flags.includes("\\Draft");
    const draftBytes = isDraft
      ? new Map(
          (
            await prisma.attachment.findMany({
              where: { messageId: message.id },
              select: { id: true, dataBase64: true },
            })
          ).map((a) => [a.id, a.dataBase64]),
        )
      : null;

    // Enrich messages with calendar invite details and RSVP status
    const enrichMessageWithInvite = async (source: typeof message) => {
      const invite = parseCalendarInviteFromAttachments(
        source.attachments.map((a) => ({ ...a, dataBase64: calendarBytes.get(a.id) })),
        source.bodyText,
      );
      const m =
        draftBytes && source.id === message.id
          ? {
              ...source,
              attachments: source.attachments.map((a) => ({ ...a, dataBase64: draftBytes.get(a.id) })),
            }
          : source;
      if (!invite) {
        return {
          ...m,
          calendarInvite: null,
          userRsvpStatus: "needs-action",
          calendarEventId: null,
        };
      }

      const userId = m.account?.userId || message.account.userId;
      const rsvp = await getExistingEventRsvp(userId, invite.uid);

      return {
        ...m,
        calendarInvite: invite,
        userRsvpStatus: rsvp.status,
        calendarEventId: rsvp.eventId || null,
      };
    };

    const enrichedMessage = {
      ...(await enrichMessageWithInvite(message)),
      unsubscribe: parseListUnsubscribe(message.rawHeaders),
    };
    const enrichedThread = await Promise.all(
      threadMessages.map(enrichMessageWithInvite),
    );

    return NextResponse.json({
      message: enrichedMessage,
      thread: enrichedThread,
    });
  } catch (error) {
    return apiError(error);
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;
    const body = await req.json();

    if (id.startsWith("sched_")) {
      const cleanId = id.slice(6);
      const updated = await scheduledEmailWorker.updateScheduledEmail(
        cleanId,
        user.id,
        body,
      );
      return NextResponse.json({ success: true, message: updated });
    }

    const existing = await prisma.message.findUnique({ where: { id }, include: OWNED_WITH_FOLDER });
    if (!existing || existing.account.userId !== user.id) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const flags = {
      ...(body.isRead !== undefined ? { isRead: Boolean(body.isRead) } : {}),
      ...(body.isStarred !== undefined ? { isStarred: Boolean(body.isStarred) } : {}),
    };
    const target =
      body.folderId && body.folderId !== existing.folderId
        ? await prisma.folder.findFirst({ where: { id: String(body.folderId), accountId: existing.accountId } })
        : null;
    if (body.folderId && body.folderId !== existing.folderId && !target) {
      return NextResponse.json({ error: "Target folder not found in this account" }, { status: 400 });
    }

    if (Object.keys(flags).length > 0) {
      await prisma.message.update({ where: { id }, data: flags });
      if (flags.isRead !== undefined) await queueForMessages([existing], flags.isRead ? "mark-read" : "mark-unread");
      if (flags.isStarred !== undefined) await queueForMessages([existing], flags.isStarred ? "star" : "unstar");
    }
    if (target) await learnSenders(user.id, await moveMessages([existing], target), target);

    const updated = await prisma.message.findUniqueOrThrow({ where: { id }, include: { folder: true } });
    eventBus.broadcast("message-updated", {
      id,
      folderId: updated.folderId,
      isRead: updated.isRead,
      isStarred: updated.isStarred,
    });
    await refreshFolderCounts([existing.folderId, updated.folderId]);

    return NextResponse.json({ success: true, message: updated });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    if (id.startsWith("sched_")) {
      const cleanId = id.slice(6);
      await scheduledEmailWorker.deleteScheduledEmail(cleanId, user.id);
      return NextResponse.json({ success: true });
    }

    const message = await prisma.message.findUnique({ where: { id }, include: OWNED_WITH_FOLDER });
    if (!message || message.account.userId !== user.id) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const trash = await resolveRoleFolder(message.accountId, "trash");
    if (message.folderId === trash.id || folderRole(message.folder) === "trash") {
      await deleteForGood([message]);
    } else {
      await moveMessages([message], trash);
      eventBus.broadcast("message-deleted", { id, folderId: message.folderId });
    }
    await refreshFolderCounts([message.folderId, trash.id]);

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
