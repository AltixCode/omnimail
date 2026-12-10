import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { loadAttachmentBase64 } from "@/server/attachment-content";
import { getOrCreateDefaultUser } from "@/lib/user";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const { id } = await params;

    const attachment = await prisma.attachment.findUnique({
      where: { id },
      include: {
        message: {
          include: {
            account: true,
            folder: true,
          },
        },
      },
    });

    if (!attachment || attachment.message.account.userId !== user.id) {
      return NextResponse.json(
        { error: "Attachment not found" },
        { status: 404 },
      );
    }

    const base64Data = await loadAttachmentBase64(attachment);

    if (!base64Data) {
      return NextResponse.json(
        { error: "Attachment content is unavailable on the server" },
        { status: 404 },
      );
    }

    const buffer = Buffer.from(base64Data, "base64");
    const safeFilename = (attachment.filename || "attachment").replace(
      /["\r\n\t]/g,
      "_",
    );

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": attachment.contentType || "application/octet-stream",
        "Content-Disposition": `attachment; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(attachment.filename || "attachment")}`,
        "Content-Length": buffer.length.toString(),
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch (error: any) {
    console.error("Error downloading attachment:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
