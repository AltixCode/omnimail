import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser } from "@/lib/user";
import imapWorkerPool from "@/server/imap-worker";
import caldavWorker, { hasCalendarSupport } from "@/server/caldav-worker";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const body = await req.json().catch(() => ({}));
    const { accountId, calendarOnly, mailOnly } = body;

    const accounts = await prisma.mailAccount.findMany({
      where: {
        userId: user.id,
        syncActive: true,
        ...(accountId ? { id: accountId } : {}),
      },
    });

    const results = await Promise.all(
      accounts.map(async (acc) => {
        let mailSync = null;
        if (!calendarOnly) {
          try {
            mailSync = await imapWorkerPool.syncAccount(acc.id);
          } catch (mailErr: any) {
            console.error(`IMAP sync failed for ${acc.emailAddress}:`, mailErr);
            mailSync = { success: false, error: mailErr?.message || String(mailErr) };
          }
        }

        let calSync = null;
        if (acc.calendarSyncActive && hasCalendarSupport(acc) && !mailOnly) {
          try {
            calSync = await caldavWorker.syncAccount(acc.id);
          } catch (calErr: any) {
            console.error(`Calendar sync failed for ${acc.emailAddress}:`, calErr);
            calSync = { success: false, error: calErr?.message || String(calErr) };
          }
        }

        // Ensure IDLE is running if mail wasn't excluded
        if (!calendarOnly) {
          imapWorkerPool.startIdle(acc.id).catch(() => {});
        }

        return {
          accountId: acc.id,
          label: acc.label,
          mail: mailSync,
          calendar: calSync,
        };
      })
    );

    return NextResponse.json({ success: true, results });
  } catch (error: any) {
    console.error("Error triggering manual sync:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
