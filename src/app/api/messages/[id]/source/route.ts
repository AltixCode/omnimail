import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { apiError } from "@/lib/api-error";
import { isOfflineDemoHost } from "@/lib/offline-demo-host";
import { getOrCreateDefaultUser } from "@/lib/user";
import { createImapClient } from "@/server/imap-client";
import { isLocalPlaceholderUid } from "@/server/sent-copy";

export const dynamic = "force-dynamic";
const MAX_BYTES = 60 * 1024 * 1024;

/** The message exactly as the mail server stores it; with ?download=1 as an .eml file. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const message = await prisma.message.findFirst({
      where: { id: (await params).id, account: { userId: user.id } },
      include: { folder: true, account: true },
    });
    if (!message) return NextResponse.json({ error: "Message not found" }, { status: 404 });
    if (isLocalPlaceholderUid(message.uid) || isOfflineDemoHost(message.account.imapHost)) {
      return NextResponse.json({ error: "The mail server does not have this message yet, so there is no original to show." }, { status: 409 });
    }

    const raw = await readOriginal(message.account, message.folder.path, message.uid);
    if (!raw) return NextResponse.json({ error: "The mail server did not return this message. Sync and try again." }, { status: 502 });

    const download = req.nextUrl.searchParams.get("download") === "1";
    const name = (message.subject ?? "").normalize("NFKD").replace(/[^\w -]+/g, "").trim().slice(0, 80) || "message";
    return new NextResponse(new Uint8Array(raw), {
      headers: {
        "Content-Type": download ? "message/rfc822" : "text/plain; charset=utf-8",
        "Content-Disposition": download ? `attachment; filename="${name}.eml"` : "inline",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return apiError(error);
  }
}

async function readOriginal(account: Parameters<typeof createImapClient>[0], path: string, uid: number): Promise<Buffer | null> {
  const client = createImapClient(account, { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(path);
    try {
      const { content } = await client.download(String(uid), undefined, { uid: true, maxBytes: MAX_BYTES });
      return content ? Buffer.concat(await Array.fromAsync(content as AsyncIterable<Buffer>)) : null;
    } finally {
      lock.release();
    }
  } catch (err) {
    console.warn("Reading an original message failed:", err instanceof Error ? err.message : err);
    return null;
  } finally {
    await client.logout().catch(() => client.close());
  }
}
