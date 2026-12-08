import { NextRequest, NextResponse } from "next/server";
import { sendEmail } from "@/server/smtp-dispatcher";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser } from "@/lib/user";
import scheduledEmailWorker from "@/server/scheduled-worker";
import { resolveEffectiveTimezone } from "@/lib/timezone";
import { recordSentContacts } from "@/lib/contacts";
import { deleteDraft } from "@/lib/drafts";
import { cleanRedundantListMarkers } from "@/lib/paste-handler";
import { runIdempotentSend, SendInProgressError } from "@/server/send-guard";
import { logActivity } from "@/lib/activity-log";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const body = await req.json();
    const {
      accountId,
      to,
      cc,
      bcc,
      subject,
      bodyText,
      bodyHtml,
      inReplyTo,
      references,
      threadId,
      attachments,
      scheduledAt,
      timezone,
      draftId,
      clientSendId,
      origin,
    } = body;
    const idempotencyKey: string | undefined =
      (typeof clientSendId === "string" && clientSendId.trim().slice(0, 100)) ||
      req.headers.get("idempotency-key")?.trim().slice(0, 100) ||
      undefined;

    if (
      !accountId ||
      !to ||
      (!Array.isArray(to) && typeof to !== "string") ||
      !subject
    ) {
      return NextResponse.json(
        { error: "Missing required fields: accountId, to, subject" },
        { status: 400 },
      );
    }

    const ownedAccount = await prisma.mailAccount.findUnique({
      where: { id: accountId },
      select: { userId: true },
    });
    if (!ownedAccount || ownedAccount.userId !== user.id) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const toArray = Array.isArray(to)
      ? to
      : to
          .split(",")
          .map((s: string) => s.trim())
          .filter(Boolean);

    const ccArray = cc
      ? Array.isArray(cc)
        ? cc
        : cc
            .split(",")
            .map((s: string) => s.trim())
            .filter(Boolean)
      : undefined;

    const bccArray = bcc
      ? Array.isArray(bcc)
        ? bcc
        : bcc
            .split(",")
            .map((s: string) => s.trim())
            .filter(Boolean)
      : undefined;

    const finalHtml = bodyHtml ? cleanRedundantListMarkers(bodyHtml) : bodyHtml;

    // Check if this email is requested to be scheduled
    if (scheduledAt) {
      const scheduledDate = new Date(scheduledAt);
      if (isNaN(scheduledDate.getTime())) {
        return NextResponse.json(
          { error: "Invalid scheduledAt timestamp." },
          { status: 400 },
        );
      }

      if (scheduledDate.getTime() <= Date.now()) {
        return NextResponse.json(
          { error: "Scheduled send time must be in the future." },
          { status: 400 },
        );
      }

      const effectiveTz = timezone || resolveEffectiveTimezone(user);

      const scheduled = await scheduledEmailWorker.createScheduledEmail({
        userId: user.id,
        accountId,
        to: toArray,
        cc: ccArray,
        bcc: bccArray,
        subject,
        bodyText,
        bodyHtml: finalHtml,
        inReplyTo,
        references,
        threadId,
        scheduledAt: scheduledDate,
        timezone: effectiveTz,
        attachments,
      });

      const allRecipients = [...toArray, ...(ccArray || []), ...(bccArray || [])];
      recordSentContacts(user.id, allRecipients);

      if (draftId) {
        await deleteDraft(user.id, draftId).catch(() => {});
      }

      await logActivity({
        userId: user.id,
        accountId,
        category: "scheduled",
        action: "schedule",
        status: "success",
        message: `Scheduled "${subject}" for ${scheduled.scheduledAt.toISOString()} (${scheduled.timezone})`,
        details: { scheduledId: scheduled.id, to: toArray },
        correlationId: idempotencyKey,
      });

      return NextResponse.json({
        success: true,
        scheduled: true,
        scheduledId: scheduled.id,
        scheduledAt: scheduled.scheduledAt.toISOString(),
        timezone: scheduled.timezone,
      });
    }

    // Immediate send. A retry carrying the same clientSendId after the SMTP
    // server already accepted the message replays that result instead of
    // sending a second copy.
    let outcome;
    try {
      outcome = await runIdempotentSend(user.id, idempotencyKey, () =>
        sendEmail({
          accountId,
          to: toArray,
          cc: ccArray,
          bcc: bccArray,
          subject,
          bodyText,
          bodyHtml: finalHtml,
          inReplyTo,
          references,
          threadId,
          attachments,
          correlationId: idempotencyKey,
          origin: typeof origin === "string" ? origin.slice(0, 40) : "web",
        }),
      );
    } catch (err) {
      if (err instanceof SendInProgressError) {
        return NextResponse.json({ error: err.message, retryable: true, inProgress: true }, { status: 409 });
      }
      throw err;
    }
    const result = outcome.result;

    if (!result.success) {
      return NextResponse.json(
        {
          error: result.error,
          retryable: result.retryable,
          errorCode: result.errorCode,
          correlationId: result.correlationId,
        },
        { status: result.retryable ? 503 : 422 },
      );
    }

    if (!outcome.duplicate) {
      const allRecipients = [...toArray, ...(ccArray || []), ...(bccArray || [])];
      recordSentContacts(user.id, allRecipients);
    }

    if (draftId) {
      await deleteDraft(user.id, draftId).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      duplicate: outcome.duplicate,
      messageId: result.messageId,
      correlationId: "correlationId" in result ? result.correlationId : idempotencyKey,
      sentCopy:
        "sentCopy" in result && result.sentCopy
          ? {
              stored: result.sentCopy.stored,
              serverCopy: result.sentCopy.serverCopy,
              folderId: result.sentCopy.folderId,
              error: result.sentCopy.error,
            }
          : null, // replayed from an earlier request: its own response carried this
    });
  } catch (error: any) {
    if (error?.status === 401) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    console.error("Error sending message via API:", error);
    return NextResponse.json({ error: error.message, retryable: true }, { status: 500 });
  }
}
