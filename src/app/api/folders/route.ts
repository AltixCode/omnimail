import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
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

    const spamFolders = activeAccounts.flatMap((a) =>
      a.folders.filter(
        (f) =>
          f.specialUse === "\\Junk" ||
          f.path.toLowerCase().includes("spam") ||
          f.name.toLowerCase().includes("spam") ||
          f.path.toLowerCase().includes("junk") ||
          f.name.toLowerCase().includes("junk")
      )
    );
    const totalSpamUnread = spamFolders.reduce((acc, f) => acc + f.unreadCount, 0);
    const totalSpamCount = spamFolders.reduce((acc, f) => acc + f.totalCount, 0);

    const draftFolders = activeAccounts.flatMap((a) =>
      a.folders.filter(
        (f) =>
          f.specialUse === "\\Drafts" ||
          f.path.toLowerCase().includes("draft") ||
          f.name.toLowerCase().includes("draft")
      )
    );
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
        folders: a.folders,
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
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
