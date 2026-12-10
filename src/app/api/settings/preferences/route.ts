import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { getOrCreateDefaultUser, UnauthenticatedError } from "@/lib/user";
import { mergePreferences, parsePreferences } from "@/lib/preferences";

export const dynamic = "force-dynamic";

function failure(error: unknown) {
  if (error instanceof UnauthenticatedError) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  console.error("Preferences error:", error);
  return NextResponse.json({ error: "Could not load settings" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    return NextResponse.json({ preferences: parsePreferences(user.preferences) });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const user = await getOrCreateDefaultUser(req);
    const patch = await req.json().catch(() => null);
    if (!patch || typeof patch !== "object") {
      return NextResponse.json({ error: "Send the settings to change as a JSON object" }, { status: 400 });
    }
    const preferences = mergePreferences(parsePreferences(user.preferences), patch);
    await prisma.user.update({ where: { id: user.id }, data: { preferences: JSON.stringify(preferences) } });
    return NextResponse.json({ preferences });
  } catch (error) {
    return failure(error);
  }
}
