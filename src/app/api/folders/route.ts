import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { folderRole } from "@/lib/folder-roles";
import { createFolder } from "@/server/folders";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const accounts = await prisma.mailAccount.findMany({
      where: { userId: user.id, syncActive: true },
      include: {
        folders: {
          orderBy: { name: "asc" },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    // Unified counts cover only accounts with sync enabled; a disabled
    // account keeps its folders (and own counts) but adds nothing to the totals.
    const activeAccounts = accounts.filter((a) => a.syncActive);
    const inboxFolders = activeAccounts.flatMap((a) =>
      a.folders.filter((f) => f.specialUse === "\\Inbox" || f.path.toUpperCase() === "INBOX")
    );
    const totalInboxUnread = inboxFolders.reduce((acc, f) => acc + f.unreadCount, 0);

    const spamFolders = activeAccounts.flatMap((a) => a.folders.filter((f) => folderRole(f) === "spam"));
    const totalSpamUnread = spamFolders.reduce((acc, f) => acc + f.unreadCount, 0);
    const totalSpamCount = spamFolders.reduce((acc, f) => acc + f.totalCount, 0);

    const draftFolders = activeAccounts.flatMap((a) => a.folders.filter((f) => folderRole(f) === "drafts"));
    const totalDraftsCount = draftFolders.reduce((acc, f) => acc + f.totalCount, 0);

    const starredCount = await prisma.message.count({
      where: {
        account: { userId: user.id, syncActive: true },
        isStarred: true,
      },
    });

    const scheduledCount = await prisma.scheduledEmail.count({
      where: {
        userId: user.id,
        status: "pending",
      },
    });

    return NextResponse.json({
      accounts: accounts.map((a) => ({
        id: a.id,
        label: a.label,
        emailAddress: a.emailAddress,
        syncStatus: a.syncStatus,
        syncActive: a.syncActive,
        lastSyncAt: a.lastSyncAt,
        folders: a.folders.map((f) => ({ ...f, role: folderRole(f) })),
      })),
      unifiedCounts: {
        inboxUnread: totalInboxUnread,
        starred: starredCount,
        drafts: totalDraftsCount,
        scheduled: scheduledCount,
        spamUnread: totalSpamUnread,
        spamCount: totalSpamCount,
      },
    });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id, accountId, name, path } = await createFolder(user.id, (await req.json()) ?? {});
    return NextResponse.json({ folder: { id, accountId, name, path } }, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
