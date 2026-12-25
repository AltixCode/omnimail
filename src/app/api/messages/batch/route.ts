import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import prisma from "@/lib/db";
import eventBus from "@/server/event-bus";
import { deleteForGood, learnSenders, moveMessages, queueForMessages, refreshFolderCounts, resolveRoleFolder, sameFolderIn } from "@/server/move-messages";
import { getOrCreateDefaultUser } from "@/lib/user";
import { messageAccountScope } from "@/lib/account-scope";
import { viewFilter } from "@/lib/mail-views";

export const dynamic = "force-dynamic";

type BatchAction =
  | "mark-read"
  | "mark-unread"
  | "star"
  | "unstar"
  | "trash"
  | "archive"
  | "inbox"
  | "spam"
  | "delete"
  | "move"
  | "snooze"
  | "unsnooze";

/** Upper bound for one "whole view" action. */
const MAX_VIEW_BATCH = 5000;

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const body = await req.json();
    let { messageIds, action, folderId, targetFolderId } = body as {
      messageIds?: string[];
      action?: BatchAction;
      folderId?: string;
      targetFolderId?: string;
    };
    const destFolderId = folderId || targetFolderId;

    // "Mark all read" and "Empty trash/spam" name a view instead of ids.
    const { view, accountId } = body as { view?: string; accountId?: string };
    const wholeView = !messageIds && Boolean(view);
    if (!messageIds && view) {
      const allowed =
        (action === "mark-read" && ["inbox", "archive", "spam", "trash", "all"].includes(view)) ||
        (action === "delete" && ["trash", "spam"].includes(view));
      if (!allowed) {
        return NextResponse.json({ error: `Cannot ${action} everything in '${view}'` }, { status: 400 });
      }
      const matches = await prisma.message.findMany({
        where: {
          ...messageAccountScope(user.id, accountId),
          AND: [viewFilter(view), action === "mark-read" ? { isRead: false } : {}],
        },
        select: { id: true },
        take: MAX_VIEW_BATCH,
      });
      if (matches.length === 0) return NextResponse.json({ success: true, count: 0 });
      messageIds = matches.map((m) => m.id);
    }

    // Removing mail for good has to be asked for. Installed mobile apps send
    // "delete" for a swipe and mean "move to Trash"; the Trash case below still
    // purges messages that are already there.
    if (action === "delete" && !wholeView && (body as { permanent?: boolean }).permanent !== true) {
      action = "trash";
    }

    const until = action === "snooze" ? new Date((body as { until?: string }).until ?? "") : null;
    if (until) {
      const ahead = until.getTime() - Date.now();
      if (!(ahead > 0 && ahead < 366 * 24 * 3600 * 1000)) {
        return NextResponse.json({ error: "Pick a snooze time within the next year" }, { status: 400 });
      }
    }

    if (!Array.isArray(messageIds) || messageIds.length === 0) {
      return NextResponse.json(
        { error: "messageIds must be a non-empty array of strings" },
        { status: 400 },
      );
    }

    if (
      !action ||
      ![
        "mark-read",
        "mark-unread",
        "star",
        "unstar",
        "trash",
        "archive",
        "inbox",
        "spam",
        "delete",
        "move",
        "snooze",
        "unsnooze",
      ].includes(action)
    ) {
      return NextResponse.json(
        { error: `Invalid action '${action}'` },
        { status: 400 },
      );
    }

    // Fetch existing messages to know their folders, accounts, and UIDs
    // (scoped to the authenticated user's own accounts only)
    const messages = await prisma.message.findMany({
      where: { id: { in: messageIds }, account: { userId: user.id } },
      select: {
        id: true,
        uid: true,
        accountId: true,
        folderId: true,
        fromAddress: true,
        isRead: true,
        isStarred: true,
        folder: {
          select: {
            id: true,
            name: true,
            path: true,
            specialUse: true,
          },
        },
      },
    });

    if (messages.length === 0) {
      return NextResponse.json({ success: true, count: 0 });
    }

    // Re-scope messageIds to only the ones the user actually owns, so every
    // downstream updateMany/deleteMany below stays within their own mail.
    messageIds = messages.map((m) => m.id);

    const affectedFolderIds = new Set<string>();
    messages.forEach((m) => affectedFolderIds.add(m.folderId));

    switch (action) {
      case "mark-read": {
        await prisma.message.updateMany({
          where: { id: { in: messageIds } },
          data: { isRead: true },
        });
        messages.forEach((m) => {
          eventBus.broadcast("message-updated", {
            id: m.id,
            folderId: m.folderId,
            isRead: true,
            isStarred: m.isStarred,
          });
        });
        await queueForMessages(messages, "mark-read");
        break;
      }

      case "mark-unread": {
        await prisma.message.updateMany({
          where: { id: { in: messageIds } },
          data: { isRead: false },
        });
        messages.forEach((m) => {
          eventBus.broadcast("message-updated", {
            id: m.id,
            folderId: m.folderId,
            isRead: false,
            isStarred: m.isStarred,
          });
        });
        await queueForMessages(messages, "mark-unread");
        break;
      }

      case "star": {
        await prisma.message.updateMany({
          where: { id: { in: messageIds } },
          data: { isStarred: true },
        });
        messages.forEach((m) => {
          eventBus.broadcast("message-updated", {
            id: m.id,
            folderId: m.folderId,
            isRead: m.isRead,
            isStarred: true,
          });
        });
        await queueForMessages(messages, "star");
        break;
      }

      case "unstar": {
        await prisma.message.updateMany({
          where: { id: { in: messageIds } },
          data: { isStarred: false },
        });
        messages.forEach((m) => {
          eventBus.broadcast("message-updated", {
            id: m.id,
            folderId: m.folderId,
            isRead: m.isRead,
            isStarred: false,
          });
        });
        await queueForMessages(messages, "unstar");
        break;
      }

      case "trash": {
        for (const [accountId, own] of Map.groupBy(messages, (m) => m.accountId)) {
          const trash = await resolveRoleFolder(accountId, "trash");
          affectedFolderIds.add(trash.id);
          await moveMessages(own, trash);
          await deleteForGood(own.filter((m) => m.folderId === trash.id));
        }
        break;
      }

      case "archive":
      case "inbox":
      case "spam": {
        for (const [accountId, own] of Map.groupBy(messages, (m) => m.accountId)) {
          const target = await resolveRoleFolder(accountId, action);
          affectedFolderIds.add(target.id);
          await learnSenders(user.id, await moveMessages(own, target), target);
        }
        break;
      }

      case "move": {
        if (!destFolderId) {
          return NextResponse.json({ error: "folderId required for action 'move'" }, { status: 400 });
        }
        const chosen = await prisma.folder.findFirst({ where: { id: destFolderId, account: { userId: user.id } } });
        if (!chosen) {
          return NextResponse.json({ error: "Target folder not found or unauthorized" }, { status: 404 });
        }
        for (const [accountId, own] of Map.groupBy(messages, (m) => m.accountId)) {
          const target = chosen.accountId === accountId ? chosen : await sameFolderIn(accountId, chosen);
          if (!target) continue;
          affectedFolderIds.add(target.id);
          await learnSenders(user.id, await moveMessages(own, target), target);
        }
        break;
      }

      case "snooze":
      case "unsnooze": {
        await prisma.message.updateMany({
          where: { id: { in: messageIds } },
          data: { snoozedUntil: until },
        });
        messages.forEach((m) => {
          eventBus.broadcast("message-updated", { id: m.id, folderId: m.folderId });
        });
        break;
      }

      case "delete": {
        await deleteForGood(messages);
        break;
      }
    }

    await refreshFolderCounts(affectedFolderIds);

    return NextResponse.json({ success: true, count: messageIds.length });
  } catch (error) {
    return apiError(error);
  }
}
