import { NextRequest, NextResponse } from "next/server";
import { verifyImageToken } from "@/lib/image-token";
import { fetchRemoteImage, ImageProxyError } from "@/server/image-proxy";

export const dynamic = "force-dynamic";

/** Loads a mail's remote image for the reader, so the sender never sees their address. */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  if (!verifyImageToken(searchParams.get("t"))) return new NextResponse("Unauthorized", { status: 401 });
  try {
    const { body, contentType } = await fetchRemoteImage(searchParams.get("url") ?? "");
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
        // An SVG opened on its own must not run as a page of this site.
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
        "Content-Disposition": "inline; filename=image",
      },
    });
  } catch (error) {
    if (error instanceof ImageProxyError) return new NextResponse(error.message, { status: error.status });
    return new NextResponse("Error proxying image", { status: 502 });
  }
}
