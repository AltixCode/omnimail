import { NextRequest, NextResponse } from "next/server";
import { aiError } from "@/lib/api-error";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser } from "@/lib/user";
import scheduledEmailWorker from "@/server/scheduled-worker";
import { translateEmail } from "@/lib/translator";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    let body: any = {};
    try {
      body = await req.json();
    } catch {
      // Body is optional
    }

    const targetLanguage = body?.targetLanguage || (user as any).targetLanguage || "English";
    const aiConfig = {
      aiProxyUrl: (user as any).aiProxyUrl,
      aiProxyToken: (user as any).aiProxyToken,
      aiModel: (user as any).aiModel,
    };

    // Handle scheduled emails
    if (id.startsWith("sched_")) {
      const scheduledMessage = await scheduledEmailWorker.getScheduledEmailDetail(
        id,
        user.id,
      );
      if (!scheduledMessage) {
        return NextResponse.json({ error: "Scheduled email not found" }, { status: 404 });
      }

      const translation = await translateEmail({
        subject: scheduledMessage.subject,
        bodyHtml: scheduledMessage.bodyHtml,
        bodyText: scheduledMessage.bodyText,
        targetLanguage,
        ...aiConfig,
      });

      return NextResponse.json({
        success: true,
        messageId: id,
        original: {
          subject: scheduledMessage.subject,
          bodyHtml: scheduledMessage.bodyHtml,
          bodyText: scheduledMessage.bodyText,
        },
        translated: translation,
      });
    }

    // Normal stored email
    const message = await prisma.message.findUnique({
      where: { id },
      include: {
        account: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!message || message.account.userId !== user.id) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const translation = await translateEmail({
      subject: message.subject,
      bodyHtml: message.bodyHtml,
      bodyText: message.bodyText,
      targetLanguage,
      ...aiConfig,
    });

    return NextResponse.json({
      success: true,
      messageId: id,
      original: {
        subject: message.subject,
        bodyHtml: message.bodyHtml,
        bodyText: message.bodyText,
      },
      translated: translation,
    });
  } catch (err) {
    return aiError(err);
  }
}
