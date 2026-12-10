import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser, UnauthenticatedError } from "@/lib/user";
import { saveDraft } from "@/lib/drafts";
import { logActivity } from "@/lib/activity-log";
import eventBus from "@/server/event-bus";

export const dynamic = "force-dynamic";

const list = (json: string | null) => (json ? (JSON.parse(json) as string[]) : []);

/** Stops a not-yet-sent email and hands it back as a draft ("Undo send"). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const id = (await params).id.replace(/^sched_/, "");

    const row = await prisma.scheduledEmail.findFirst({
      where: { id, userId: user.id },
      include: { attachments: true },
    });
    if (!row) return NextResponse.json({ error: "Email not found" }, { status: 404 });

    // Claim it, so the send worker cannot pick it up between check and delete.
    const claimed = await prisma.scheduledEmail.updateMany({
      where: { id, status: { in: ["pending", "failed"] } },
      data: { status: "cancelled" },
    });
    if (claimed.count === 0) {
      return NextResponse.json({ error: "Too late to undo: the email has already gone out." }, { status: 409 });
    }

    let draftId: string;
    try {
      const draft = await saveDraft(user.id, {
        accountId: row.accountId,
        to: list(row.toAddresses),
        cc: list(row.ccAddresses),
        bcc: list(row.bccAddresses),
        subject: row.subject,
        bodyText: row.bodyText ?? undefined,
        bodyHtml: row.bodyHtml ?? undefined,
        inReplyTo: row.inReplyTo ?? undefined,
        references: row.references ?? undefined,
        threadId: row.threadId ?? undefined,
        attachments: row.attachments.map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          size: a.size,
          content: a.dataBase64,
        })),
      });
      draftId = draft.id;
    } catch (err) {
      await prisma.scheduledEmail.update({ where: { id }, data: { status: row.status } });
      throw err;
    }

    await prisma.scheduledEmail.delete({ where: { id } });
    eventBus.broadcast("scheduled-updated", { action: "deleted", id, accountId: row.accountId });
    await logActivity({
      userId: user.id,
      accountId: row.accountId,
      category: "send",
      action: "undo",
      status: "success",
      message: `Undid sending "${row.subject}"; saved as a draft`,
    });
    return NextResponse.json({ success: true, draftId });
  } catch (error) {
    if (error instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Undo send failed:", error);
    return NextResponse.json({ error: "Could not undo the send" }, { status: 500 });
  }
}
