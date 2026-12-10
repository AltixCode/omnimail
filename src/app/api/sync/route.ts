import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser, UnauthenticatedError } from "@/lib/user";
import imapWorkerPool from "@/server/imap-worker";
import caldavWorker, { hasCalendarSupport } from "@/server/caldav-worker";
import { settleWithin } from "@/lib/settle-within";

export const dynamic = "force-dynamic";

// How long a manual sync request stays open. Clients that send nothing (older
// app builds) get the default, so none of them waits on a slow mail server.
const DEFAULT_WAIT_MS = 6_000;
const MAX_WAIT_MS = 25_000;

function errorResponse(error: unknown) {
  if (error instanceof UnauthenticatedError) {
    return NextResponse.json({ error: error.message }, { status: 401 });
  }
  console.error("Error in manual sync:", error);
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

const failure = (error: unknown) => ({
  success: false,
  newCount: 0,
  error: error instanceof Error ? error.message : String(error),
});

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const accountId = new URL(req.url).searchParams.get("accountId") || undefined;
    const accounts = await prisma.mailAccount.findMany({
      where: { userId: user.id, syncActive: true, ...(accountId ? { id: accountId } : {}) },
      select: { id: true, label: true, lastSyncAt: true, syncStatus: true, lastError: true },
    });
    const rows = accounts.map((a) => ({
      ...a,
      syncing: imapWorkerPool.isSyncing(a.id) || caldavWorker.isSyncing(a.id),
    }));
    return NextResponse.json({ syncing: rows.some((a) => a.syncing), accounts: rows });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const body = await req.json().catch(() => ({}));
    const { accountId, calendarOnly, mailOnly } = body;
    const waitMs =
      typeof body.waitMs === "number" && Number.isFinite(body.waitMs)
        ? Math.min(MAX_WAIT_MS, Math.max(0, body.waitMs))
        : DEFAULT_WAIT_MS;

    const accounts = await prisma.mailAccount.findMany({
      where: {
        userId: user.id,
        syncActive: true,
        ...(accountId ? { id: accountId } : {}),
      },
    });

    const results = await Promise.all(
      accounts.map(async (acc) => {
        const work = (async () => {
          const mail = calendarOnly
            ? null
            : await imapWorkerPool.syncAccount(acc.id).catch((err) => {
                console.error(`IMAP sync failed for ${acc.emailAddress}:`, err);
                return failure(err);
              });

          const calendar =
            acc.calendarSyncActive && hasCalendarSupport(acc) && !mailOnly
              ? await caldavWorker.syncAccount(acc.id).catch((err) => {
                  console.error(`Calendar sync failed for ${acc.emailAddress}:`, err);
                  return failure(err);
                })
              : null;

          // Ensure IDLE is running if mail wasn't excluded
          if (!calendarOnly) imapWorkerPool.startIdle(acc.id).catch(() => {});

          return { mail, calendar };
        })();

        const settled = await settleWithin(work, waitMs);
        return {
          accountId: acc.id,
          label: acc.label,
          pending: !settled.done,
          mail: settled.done ? settled.value.mail : null,
          calendar: settled.done ? settled.value.calendar : null,
        };
      }),
    );

    return NextResponse.json({
      success: true,
      pending: results.some((r) => r.pending),
      results,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
