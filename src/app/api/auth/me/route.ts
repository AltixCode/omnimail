import { NextRequest, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import prisma from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { createImageToken } from "@/lib/image-token";
import { oidcEnabled } from "@/lib/oidc";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    // Check if any admin user with a password exists
    const adminUser = await prisma.user.findFirst({
      where: {
        passwordHash: { not: null },
      },
    });

    const setupRequired = !adminUser;

    const user = await getCurrentUser(req);

    return NextResponse.json({
      authenticated: Boolean(user),
      setupRequired,
      oidcEnabled: oidcEnabled(),
      user: user || null,
      imageToken: user ? createImageToken() : null,
    });
  } catch (error) {
    return apiError(error);
  }
}
