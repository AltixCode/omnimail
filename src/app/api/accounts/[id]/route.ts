import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import imapWorkerPool from "@/server/imap-worker";
import { getOrCreateDefaultUser } from "@/lib/user";

import caldavWorker, { hasCalendarSupport } from "@/server/caldav-worker";
import eventBus from "@/server/event-bus";
import { logActivity } from "@/lib/activity-log";

export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    const existing = await prisma.mailAccount.findUnique({
      where: { id },
      select: { userId: true, emailAddress: true },
    });
    if (!existing || existing.userId !== user.id) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    // Stop IDLE and CalDAV workers
    await imapWorkerPool.stopAccount(id);
    caldavWorker.stopAccount(id);

    await prisma.mailAccount.delete({
      where: { id },
    });

    eventBus.broadcast("accounts-changed", { userId: user.id, accountId: id, change: "deleted" });
    await logActivity({
      userId: user.id,
      category: "account",
      action: "delete",
      status: "success",
      message: `Removed ${existing.emailAddress}`,
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    const existing = await prisma.mailAccount.findUnique({
      where: { id },
      select: { userId: true, syncActive: true, emailAddress: true },
    });
    if (!existing || existing.userId !== user.id) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const body = await req.json();

    const signature =
      body.signature === undefined ? undefined : String(body.signature ?? "").slice(0, 5000) || null;
    // A signature edit has nothing to do with the connection: no restart, no
    // clearing of the account's sync status.
    if (signature !== undefined && Object.keys(body).length === 1) {
      await prisma.mailAccount.update({ where: { id }, data: { signature } });
      eventBus.broadcast("accounts-changed", { userId: user.id, accountId: id, change: "updated" });
      return NextResponse.json({ success: true });
    }

    const dataToUpdate: any = {};
    if (signature !== undefined) dataToUpdate.signature = signature;
    if (body.label !== undefined) dataToUpdate.label = body.label;
    if (body.emailAddress !== undefined)
      dataToUpdate.emailAddress = body.emailAddress;

    // IMAP Settings
    if (body.imapHost !== undefined) dataToUpdate.imapHost = body.imapHost;
    if (body.imapPort !== undefined)
      dataToUpdate.imapPort = Number(body.imapPort);
    if (body.imapSecure !== undefined)
      dataToUpdate.imapSecure = Boolean(body.imapSecure);
    if (body.imapUser !== undefined) dataToUpdate.imapUser = body.imapUser;
    if (body.imapPassword)
      dataToUpdate.imapPassEnc = encryptSecret(body.imapPassword);

    // SMTP Settings
    if (body.smtpHost !== undefined) dataToUpdate.smtpHost = body.smtpHost;
    if (body.smtpPort !== undefined)
      dataToUpdate.smtpPort = Number(body.smtpPort);
    if (body.smtpSecure !== undefined)
      dataToUpdate.smtpSecure = Boolean(body.smtpSecure);
    if (body.smtpUser !== undefined) dataToUpdate.smtpUser = body.smtpUser;
    if (body.smtpPassword)
      dataToUpdate.smtpPassEnc = encryptSecret(body.smtpPassword);

    // CalDAV Settings
    if (body.caldavUrl !== undefined) {
      let cUrl = body.caldavUrl ? String(body.caldavUrl).trim() : null;
      if (cUrl && cUrl.includes("mail.purelymail.com")) {
        cUrl = "https://purelymail.com/dav/";
      } else if (
        cUrl &&
        (cUrl.endsWith("/begenda/dav/users/") ||
          cUrl.endsWith("/begenda/dav/users"))
      ) {
        const u = body.caldavUser || body.imapUser;
        if (u) cUrl = `${cUrl.replace(/\/+$/, "")}/${encodeURIComponent(u)}/`;
      }
      dataToUpdate.caldavUrl = cUrl;
    }
    if (body.caldavUser !== undefined)
      dataToUpdate.caldavUser = body.caldavUser || null;
    if (body.caldavPassword)
      dataToUpdate.caldavPassEnc = encryptSecret(body.caldavPassword);

    // Sync & Engine Parameters
    if (body.syncActive !== undefined)
      dataToUpdate.syncActive = Boolean(body.syncActive);
    if (body.calendarSyncActive !== undefined)
      dataToUpdate.calendarSyncActive = Boolean(body.calendarSyncActive);
    if (body.syncIntervalMinutes !== undefined)
      dataToUpdate.syncIntervalMinutes = Number(body.syncIntervalMinutes);
    if (body.enableIdle !== undefined)
      dataToUpdate.enableIdle = Boolean(body.enableIdle);
    if (body.syncMaxMessages !== undefined)
      dataToUpdate.syncMaxMessages = Number(body.syncMaxMessages);
    if (body.syncFolderScope !== undefined)
      dataToUpdate.syncFolderScope = String(body.syncFolderScope);
    if (body.caldavSyncIntervalMinutes !== undefined)
      dataToUpdate.caldavSyncIntervalMinutes = Number(
        body.caldavSyncIntervalMinutes,
      );

    // Reset syncStatus to idle so UI immediately updates from error state
    dataToUpdate.syncStatus = "idle";
    dataToUpdate.lastError = null;

    const updated = await prisma.mailAccount.update({
      where: { id },
      data: dataToUpdate,
    });

    // Restart workers if account is active
    await imapWorkerPool.stopAccount(id);
    caldavWorker.stopAccount(id);

    eventBus.broadcast("accounts-changed", { userId: user.id, accountId: id, change: "updated" });
    const changedFields = Object.keys(dataToUpdate).filter(
      (k) => !["syncStatus", "lastError"].includes(k),
    );
    await logActivity({
      userId: user.id,
      accountId: id,
      category: "account",
      action:
        existing.syncActive !== updated.syncActive
          ? updated.syncActive
            ? "enable"
            : "disable"
          : "update",
      status: "success",
      message:
        existing.syncActive !== updated.syncActive
          ? `${updated.syncActive ? "Enabled" : "Disabled"} sync for ${updated.emailAddress}${
              updated.syncActive ? "" : ": no new mail, counts or notifications from it"
            }`
          : `Updated settings for ${updated.emailAddress}`,
      details: { fields: changedFields },
    });

    if (updated.syncActive) {
      setTimeout(async () => {
        try {
          await imapWorkerPool.syncAccount(id);
          await imapWorkerPool.startIdle(id);
          if (updated.calendarSyncActive && hasCalendarSupport(updated)) {
            await caldavWorker.rescheduleAccount(id);
            await caldavWorker.syncAccount(id);
          }
        } catch (syncErr) {
          console.error("Worker sync failed after account update:", syncErr);
        }
      }, 100);
    }

    if (body.syncActive !== undefined || body.calendarSyncActive !== undefined) {
      eventBus.broadcast("calendar-updated", { accountId: id });
      eventBus.broadcast("folder-updated", { accountId: id });
    }

    const { imapPassEnc: _imapPass, smtpPassEnc: _smtpPass, caldavPassEnc: _calPass, ...safeAccount } = updated;
    return NextResponse.json({ success: true, account: safeAccount });
  } catch (error: any) {
    console.error("Failed to update account:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
