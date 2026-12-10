import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { sendPushNotificationToUser } from "@/lib/push-notifications";
import { buildMailPush } from "@/lib/mail-notification";
import { parsePreferences } from "@/lib/preferences";
import prisma from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Shaped like a real new-mail push, so it shows what the settings will look like.
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { preferences: true } });
    const prefs = parsePreferences(row?.preferences);
    const result = await sendPushNotificationToUser(user.id, (platform) => ({
      ...buildMailPush(
        {
          messageId: "test",
          accountId: "test",
          folderId: "test",
          accountEmail: user.email,
          fromName: "OmniMail",
          fromAddress: user.email,
          subject: "Test notification",
          bodyText: "New mail will look like this: sender, subject and the first lines of the message.",
          bodyHtml: null,
          hasAttachments: false,
        },
        prefs,
        platform,
        0,
      ),
      badge: undefined,
      data: { type: "test", timestamp: Date.now() },
    }));

    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error("POST /api/devices/test-push error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
