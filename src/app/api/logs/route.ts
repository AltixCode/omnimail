import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser } from "@/lib/user";
import { listActivity, logActivity, type ActivityStatus } from "@/lib/activity-log";

export const dynamic = "force-dynamic";

const CLIENT_STATUSES = new Set<ActivityStatus>(["started", "success", "failure", "retry", "info"]);

/** The signed-in user's activity log, newest first. */
export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const sp = new URL(req.url).searchParams;
    const page = await listActivity(user.id, {
      category: sp.get("category") || undefined,
      status: sp.get("status") || undefined,
      accountId: sp.get("accountId") || undefined,
      correlationId: sp.get("correlationId") || undefined,
      cursor: sp.get("cursor") || undefined,
      limit: Number(sp.get("limit")) || 50,
    });
    return NextResponse.json(page);
  } catch (error: any) {
    if (error?.status === 401) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

/**
 * A client reports what it saw: an action that failed before reaching the
 * server (offline, timeout) or that it gave up on after retrying. Stored under
 * category "client" so it can never be mistaken for a server-side record.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string" || typeof body.message !== "string") {
      return NextResponse.json({ error: "action and message are required" }, { status: 400 });
    }
    const status = (typeof body.status === "string" ? body.status : "info") as ActivityStatus;
    if (!CLIENT_STATUSES.has(status)) {
      return NextResponse.json({ error: "invalid status" }, { status: 400 });
    }
    let accountId: string | null = null;
    if (typeof body.accountId === "string" && body.accountId) {
      const acc = await prisma.mailAccount.findUnique({ where: { id: body.accountId }, select: { userId: true } });
      if (acc?.userId === user.id) accountId = body.accountId;
    }
    await logActivity({
      userId: user.id,
      accountId,
      category: "client",
      action: body.action.slice(0, 100),
      status,
      message: body.message.slice(0, 500),
      details: body.details,
      correlationId: typeof body.correlationId === "string" ? body.correlationId.slice(0, 100) : null,
    });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    if (error?.status === 401) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
